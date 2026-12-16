from dataclasses import dataclass

import httpx
from pydantic import BaseModel, ConfigDict, NonNegativeInt, ValidationError

from .config import Chat, Persona


class InputDetails(BaseModel):
    model_config = ConfigDict(strict=True)
    cached_tokens: NonNegativeInt | None = None
    cache_write_tokens: NonNegativeInt | None = None


class OutputDetails(BaseModel):
    model_config = ConfigDict(strict=True)
    reasoning_tokens: NonNegativeInt | None = None


class Usage(BaseModel):
    model_config = ConfigDict(strict=True)
    input_tokens: NonNegativeInt
    output_tokens: NonNegativeInt
    input_tokens_details: InputDetails | None = None
    output_tokens_details: OutputDetails | None = None


class Part(BaseModel):
    type: str
    text: str | None = None
    refusal: str | None = None


class Message(BaseModel):
    type: str
    role: str | None = None
    content: list[Part] | None = None


class Response(BaseModel):
    id: str
    model: str
    status: str
    output: list[Message]
    usage: Usage | None = None


@dataclass(frozen=True)
class Result:
    text: str | None = None
    error: str | None = None
    response_id: str | None = None
    actual_model: str | None = None
    usage: Usage | None = None


async def respond(
    client: httpx.AsyncClient, chat: Chat, persona: Persona, messages: list[dict[str, str]]
) -> Result:
    if chat.provider == "mock":
        return Result(
            text=f"[模拟 · {persona.name}] {messages[-1]['content']}", actual_model="echo"
        )

    try:
        reply = await client.post(
            "https://api.openai.com/v1/responses",
            json={
                "model": chat.model,
                "reasoning": {"effort": chat.effort},
                "instructions": f"你的名字是{persona.name}。\n{persona.instructions}",
                "input": messages,
                "max_output_tokens": chat.max_output_tokens,
                "store": False,
            },
        )
        if not reply.is_success:
            return Result(error=f"upstream_http_{reply.status_code}")
        response = Response.model_validate_json(reply.content)
    except httpx.HTTPError:
        return Result(error="upstream_transport_unknown")
    except ValidationError:
        return Result(error="invalid_response")

    parts = [
        part
        for item in response.output
        if item.type == "message" and item.role == "assistant"
        for part in item.content or []
    ]
    text = "\n".join(
        value
        for part in parts
        if (value := {"output_text": part.text, "refusal": part.refusal}.get(part.type))
    ).strip()
    error = None
    if response.status != "completed":
        error = "upstream_incomplete"
    elif not text:
        error = "missing_text"
    return Result(
        text=text if not error else None,
        error=error,
        actual_model=response.model,
        response_id=response.id,
        usage=response.usage,
    )
