"""Run a local mock conversation, restart the installed server and check persistence."""

import asyncio
import re
import secrets
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import httpx


@asynccontextmanager
async def server(directory):
    token = secrets.token_urlsafe(32)
    process = await asyncio.create_subprocess_exec(
        str(Path(sys.executable).with_name("assistant-harness")),
        "--config",
        str(Path(__file__).with_name("mock.toml").resolve()),
        "--data-dir",
        directory,
        "--port",
        "0",
        env={"HARNESS_LOCAL_TOKEN": token},
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        async with asyncio.timeout(15):
            async for line in process.stderr:
                match = re.search(rb"http://127\.0\.0\.1:\d+", line)
                if match:
                    break
            else:
                raise RuntimeError("runtime did not start")
        async with httpx.AsyncClient(
            base_url=match[0].decode(),
            headers={"Authorization": f"Bearer {token}"},
            trust_env=False,
        ) as client:
            yield client
    finally:
        if process.returncode is None:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), timeout=10)
            except TimeoutError:
                process.kill()
                await process.wait()


async def demo():
    with TemporaryDirectory() as directory:
        async with server(directory) as client:
            persona = (await client.get("/v1/personas")).raise_for_status().json()[0]
            created = await client.post("/v1/conversations", json={"persona_id": persona["id"]})
            url = "/v1/conversations/" + created.raise_for_status().json()["id"]
            first = {"request_id": str(uuid4()), "text": "今天讨论读书计划。"}
            response = await client.post(url + "/messages", json=first)
            turn = response.raise_for_status().json()
            print(turn["assistant_text"])

        async with server(directory) as client:
            history = (await client.get(url)).raise_for_status().json()["turns"]
            assert history == [turn]
            replay = await client.post(url + "/messages", json=first)
            assert replay.raise_for_status().json() == turn
            print("重启后恢复首轮，同一请求重放未增加轮次。")
            second = {"request_id": str(uuid4()), "text": "先读第一章。"}
            response = await client.post(url + "/messages", json=second)
            print(response.raise_for_status().json()["assistant_text"])
            (row,) = (await client.get("/v1/usage")).raise_for_status().json()
            assert row["provider"] == "mock" and row["completed"] == row["turns"] == 2
            assert row["metered"] == 0 and row["input_tokens"] is None
            print("Usage", row)


if __name__ == "__main__":
    asyncio.run(demo())
