import asyncio
import json
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from assistant_harness.api import create_app
from assistant_harness.config import Settings, load_settings
from assistant_harness.store import Store

pytestmark = pytest.mark.anyio
TOKEN = "local-fixture-only-" + "x" * 32
PERSONAS = [
    {"id": "one", "name": "甲", "instructions": "只说短句"},
    {"id": "two", "name": "乙", "instructions": "另一个人格"},
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    monkeypatch.setenv("HARNESS_LOCAL_TOKEN", TOKEN)
    monkeypatch.setenv("HARNESS_OPENAI_API_KEY", "fixture-only")


def settings(model="gpt-6.2-sol", personas=PERSONAS):
    return Settings.model_validate(
        {
            "chat": {"provider": "openai", "model": model, "effort": "medium", "history_turns": 1},
            "personas": personas,
        }
    )


def mock_settings():
    return load_settings(Path(__file__).parents[1] / "examples/mock.toml")


@asynccontextmanager
async def runtime(path, responder=None, config=None):
    def deny(request):
        pytest.fail("unexpected network request")

    app = create_app(config or settings(), path, transport=httpx.MockTransport(responder or deny))
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://127.0.0.1",
            headers={"authorization": f"Bearer {TOKEN}"},
        ) as client,
    ):
        yield client


async def create(client, persona="one"):
    response = await client.post("/v1/conversations", json={"persona_id": persona})
    assert response.status_code == 201
    return "/v1/conversations/" + response.json()["id"]


async def send(client, url, text="你好", key=None):
    return await client.post(
        url + "/messages", json={"text": text, "request_id": key or str(uuid4())}
    )


def completion(text="回复"):
    return {
        "id": "resp_fixture",
        "model": "gpt-6.2-sol-snapshot",
        "status": "completed",
        "output": [
            {"type": "reasoning", "summary": []},
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": text}],
            },
        ],
        "usage": {
            "input_tokens": 100,
            "output_tokens": 20,
            "input_tokens_details": {"cached_tokens": 60, "cache_write_tokens": 10},
            "output_tokens_details": {"reasoning_tokens": 8},
        },
    }


async def test_no_implicit_account_or_fallback(tmp_path, monkeypatch):
    monkeypatch.delenv("HARNESS_OPENAI_API_KEY")
    monkeypatch.setenv("OPENAI_API_KEY", "unrelated-fixture")
    with pytest.raises(ValueError, match="HARNESS_OPENAI_API_KEY"):
        create_app(settings(), tmp_path)
    async with runtime(tmp_path, config=mock_settings()) as client:
        assert (await client.get("/v1/personas")).json() == [{"id": "baili", "name": "白璃"}]
        url = await create(client, "baili")
        assert (await send(client, url)).json()["assistant_text"] == "[模拟 · 白璃] 你好"
        (row,) = (await client.get("/v1/usage")).json()
        assert row["metered"] == 0 and row["input_tokens"] is None
    monkeypatch.delenv("HARNESS_LOCAL_TOKEN")
    with pytest.raises(ValueError, match="HARNESS_LOCAL_TOKEN"):
        create_app(mock_settings(), tmp_path)


async def test_config_rejects_ambiguous_identity_and_unknown_settings():
    with pytest.raises(ValidationError):
        settings(personas=[PERSONAS[0], PERSONAS[0]])
    for chat in [
        {"provider": "openai", "model": "fixture"},
        {"provider": "mock", "model": "echo", "api_key": "no-inline-key"},
        {"provider": "other", "model": "test"},
    ]:
        with pytest.raises(ValidationError):
            Settings.model_validate({"chat": chat, "personas": PERSONAS})


async def test_auth_host_validation_and_invalid_input(tmp_path):
    async with runtime(tmp_path) as client:
        assert (
            await client.get("/v1/usage", headers={"authorization": "Bearer wrong"})
        ).status_code == 401
        assert (await client.get("/v1/usage", headers={"host": "example.org"})).status_code == 400
        assert (
            await client.post("/v1/conversations", json={"persona_id": "absent"})
        ).status_code == 404
        assert (await client.get("/v1/conversations/" + str(uuid4()))).status_code == 404
        url = await create(client)
        assert (await send(client, url, "   ")).status_code == 422
        assert (await client.get("/v1/usage")).json() == []


async def test_responses_contract_persona_snapshot_restart_history_and_usage(tmp_path):
    sent = []

    def serve(request):
        assert request.method == "POST"
        assert str(request.url) == "https://api.openai.com/v1/responses"
        assert request.headers["authorization"] == "Bearer fixture-only"
        sent.append(json.loads(request.content))
        return httpx.Response(200, json=completion())

    async with runtime(tmp_path, serve) as client:
        url = await create(client)
        assert (await send(client, url, "第一条")).status_code == 200
        second = await create(client, "two")
        assert (await send(client, second, "私有")).status_code == 200
        assert sent[1]["instructions"].endswith("另一个人格")
        assert sent[1]["input"] == [{"role": "user", "content": "私有"}]
    revised = settings(personas=[dict(PERSONAS[0], instructions="已改")])
    async with runtime(tmp_path, serve, revised) as client:
        await send(client, url, "第二条")
        await send(client, url, "第三条")
        assert sent[-1] == {
            "model": "gpt-6.2-sol",
            "reasoning": {"effort": "medium"},
            "store": False,
            "max_output_tokens": 1024,
            "instructions": "你的名字是甲。\n只说短句",
            "input": [
                {"role": "user", "content": "第二条"},
                {"role": "assistant", "content": "回复"},
                {"role": "user", "content": "第三条"},
            ],
        }
        assert len((await client.get(url)).json()["turns"]) == 3
        (row,) = (await client.get("/v1/usage")).json()
        assert row["actual_model"] == "gpt-6.2-sol-snapshot"
        assert [
            row[k]
            for k in (
                "completed",
                "metered",
                "input_tokens",
                "output_tokens",
                "cached_tokens",
                "cache_write_tokens",
                "reasoning_tokens",
            )
        ] == [4, 4, 400, 80, 240, 40, 32]
    async with runtime(tmp_path, config=settings(model="other")) as client:
        assert (await send(client, url)).status_code == 409
    assert b"fixture-only" not in (tmp_path / "sessions.sqlite3").read_bytes()


async def test_concurrent_replay_and_independent_conversations(tmp_path):
    started, finish = asyncio.Event(), asyncio.Event()
    calls = []

    async def serve(request):
        calls.append(request)
        if len(calls) == 1:
            started.set()
            await finish.wait()
        return httpx.Response(200, json=completion())

    async with runtime(tmp_path, serve) as client:
        url, other = await create(client), await create(client)
        key = str(uuid4())
        async with asyncio.timeout(10):
            first = asyncio.create_task(send(client, url, key=key))
            try:
                await started.wait()
                assert (await send(client, url, key=key)).status_code == 202
                assert (await send(client, url)).status_code == 409
                assert (await send(client, other)).status_code == 200
            finally:
                finish.set()
                original = await first
        assert (await send(client, url, key=key)).json() == original.json()
        assert (await send(client, url, "改写", key)).status_code == 409
        assert len(calls) == 2


@pytest.mark.parametrize("status", [401, 429, 503, 302])
async def test_upstream_failure_is_sanitized_without_retry(tmp_path, status):
    calls = []

    def serve(request):
        calls.append(request)
        return httpx.Response(
            status, text="sensitive diagnostic", headers={"location": "https://example.org"}
        )

    async with runtime(tmp_path, serve) as client:
        url = await create(client)
        key = str(uuid4())
        for _ in range(2):
            response = await send(client, url, key=key)
            assert response.status_code == 502
            assert "sensitive" not in response.text
            assert response.json()["error"] == f"upstream_http_{status}"
        assert len(calls) == 1
        (row,) = (await client.get("/v1/usage")).json()
        assert row["failed"] == 1 and row["metered"] == 0


async def test_partial_response_keeps_usage_without_polluting_history(tmp_path):
    sent = []

    def serve(request):
        sent.append(json.loads(request.content))
        data = completion()
        if len(sent) == 1:
            data["status"] = "incomplete"
        return httpx.Response(200, json=data)

    async with runtime(tmp_path, serve) as client:
        url = await create(client)
        first = await send(client, url, "failed")
        assert first.status_code == 502 and first.json()["assistant_text"] is None
        assert (await send(client, url)).status_code == 200
        assert len(sent[-1]["input"]) == 1
        (row,) = (await client.get("/v1/usage")).json()
        assert row["failed"] == 1 and row["metered"] == 2 and row["input_tokens"] == 200


async def test_single_owner_recovery_no_reissue(tmp_path):
    store = Store(tmp_path)
    cfg = settings()
    key = str(uuid4())
    with store.running():
        cid = store.create(cfg.personas[0], cfg.chat)
        store.begin(cid, key, "你好", cfg.chat)
        with pytest.raises(BlockingIOError), Store(tmp_path).running():
            pytest.fail("second owner")
    async with runtime(tmp_path) as client:
        turn = await send(client, "/v1/conversations/" + cid, key=key)
        assert turn.status_code == 409 and turn.json()["state"] == "interrupted"
        (row,) = (await client.get("/v1/usage")).json()
        assert row["interrupted"] == 1 and row["metered"] == 0
    with sqlite3.connect(store.path) as db:
        assert db.execute("PRAGMA journal_mode").fetchone() == ("wal",)
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)


@pytest.mark.parametrize("case", ["timeout", "malformed", "empty", "no_usage"])
async def test_unknown_outcomes_and_missing_usage(tmp_path, case):
    def serve(request):
        if case == "timeout":
            raise httpx.ReadTimeout("private upstream details", request=request)
        if case == "malformed":
            return httpx.Response(200, content=b"private upstream details")
        data = completion()
        if case == "empty":
            data["output"] = []
        else:
            data.pop("usage")
        return httpx.Response(200, json=data)

    async with runtime(tmp_path, serve) as client:
        url = await create(client)
        response = await send(client, url)
        assert "private upstream details" not in response.text
        assert response.status_code == (200 if case == "no_usage" else 502)
        (row,) = (await client.get("/v1/usage")).json()
        if case == "empty":
            assert row["input_tokens"] == 100
        else:
            assert row["metered"] == 0 and row["output_tokens"] is None


async def test_cancellation_releases_conversation_without_replaying_unknown_call(tmp_path):
    started = asyncio.Event()

    async def serve(request):
        if not started.is_set():
            started.set()
            await asyncio.Event().wait()
        return httpx.Response(200, json=completion())

    async with runtime(tmp_path, serve) as client:
        url = await create(client)
        key = str(uuid4())
        async with asyncio.timeout(10):
            task = asyncio.create_task(send(client, url, key=key))
            await started.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        previous = await send(client, url, key=key)
        assert previous.json()["error"] == "outcome_unknown"
        assert (await send(client, url)).status_code == 200
