import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path
from secrets import compare_digest
from uuid import UUID

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import Settings
from .provider import Result, respond
from .store import Conflict, ConversationNotFound, Store


class Create(BaseModel):
    model_config = ConfigDict(extra="forbid")
    persona_id: str


class Send(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: UUID
    text: str = Field(min_length=1, max_length=16000)


def create_app(
    settings: Settings, directory: Path, *, transport: httpx.AsyncBaseTransport | None = None
) -> FastAPI:
    token = os.environ.get("HARNESS_LOCAL_TOKEN", "")
    if len(token) < 32 or not token.isascii() or not token.isprintable() or " " in token:
        raise ValueError("HARNESS_LOCAL_TOKEN must have at least 32 visible ASCII characters")
    headers = {}
    if settings.chat.provider == "openai":
        key = os.environ.get("HARNESS_OPENAI_API_KEY", "")
        if not key or not key.isascii() or not key.isprintable() or " " in key:
            raise ValueError("HARNESS_OPENAI_API_KEY is required for openai")
        headers["Authorization"] = f"Bearer {key}"
    store = Store(directory)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        with store.running():
            async with httpx.AsyncClient(
                headers=headers, transport=transport, trust_env=False, timeout=60
            ) as client:
                app.state.client = client
                yield

    async def authorize(request: Request):
        if not compare_digest(
            request.headers.get("authorization", "").encode(), f"Bearer {token}".encode()
        ):
            raise HTTPException(401, "unauthorized")

    app = FastAPI(lifespan=lifespan, dependencies=[Depends(authorize)], openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        return JSONResponse({"detail": "invalid_request"}, status_code=422)

    @app.exception_handler(Conflict)
    async def conflict(request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.exception_handler(ConversationNotFound)
    async def missing(request, exc):
        return JSONResponse({"detail": "conversation_not_found"}, status_code=404)

    @app.get("/v1/personas")
    def personas():
        return [{"id": p.id, "name": p.name} for p in settings.personas]

    @app.post("/v1/conversations", status_code=201)
    def create(body: Create):
        for persona in settings.personas:
            if body.persona_id == persona.id:
                return {"id": store.create(persona, settings.chat)}
        raise HTTPException(404, "persona_not_found")

    @app.get("/v1/conversations/{conversation_id}")
    def read(conversation_id: UUID):
        return store.read(str(conversation_id))

    @app.post("/v1/conversations/{conversation_id}/messages")
    async def send(conversation_id: UUID, body: Send):
        cid, key = str(conversation_id), str(body.request_id)
        context = await asyncio.to_thread(store.begin, cid, key, body.text, settings.chat)
        if context is not None:
            persona, messages = context
            result = Result(error="outcome_unknown")
            try:
                result = await respond(app.state.client, settings.chat, persona, messages)
            finally:
                await asyncio.to_thread(store.finish, cid, key, result)
        turn = await asyncio.to_thread(store.read, cid, key)
        status = {"pending": 202, "completed": 200, "failed": 502, "interrupted": 409}
        return JSONResponse(turn, status_code=status[turn["state"]])

    @app.get("/v1/usage")
    def usage():
        return store.usage()

    return app
