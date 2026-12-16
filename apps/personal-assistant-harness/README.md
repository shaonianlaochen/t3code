# Personal Assistant Harness · M1

单用户本机文字聊天运行时。独立版本 0.1.0。使用 Linux、CPython 3.13、支持 WAL、JSON 和 FTS5 trigram 的 SQLite（建议 3.46 或更新）。当前依赖 Linux 文件锁，尚未提供 Windows 原生服务。无需启动 T3、Node 或外部数据库。无产品遥测和默认外部网络请求。

## 无密钥体验

在应用目录或解压后的源码包中使用 uv。演示自动创建临时目录和本地认证令牌，只使用模拟人格。它启动两个先后运行的短时进程，在本机真实 HTTP 上验证聊天、重启续聊、重放与用量，结束后关闭服务并清理演示数据。

~~~bash
uv sync --locked --python 3.13
uv run --locked python examples/demo.py
~~~

## 本机交互

配置保存在私有目录，实例 ID、名称、表达指令均从 TOML 读取。示例中的白璃仅是首个实例。可追加多个不同 ID 的 [[personas]]。下列命令只启用模拟模式，本地令牌每次随机生成，退出 shell 后失效。要保留数据使用相同的数据目录。

~~~bash
umask 077
home="$HOME/.local/share/personal-assistant-harness"
mkdir -p "$home"
cp -n examples/mock.toml "$home/chat.toml"
export HARNESS_LOCAL_TOKEN="$(uv run --locked python -c 'import secrets; print(secrets.token_urlsafe(32))')"
uv run --locked assistant-harness --config "$home/chat.toml" --data-dir "$home/data"
~~~

服务仅监听 127.0.0.1，默认端口 8787。所有接口需要 Authorization Bearer 本地令牌，至少 32 个可见非空格 ASCII 字符。不同于上游 API 密钥。本阶段是同一可信用户的本地接口，不能对外暴露或用作多用户隔离层。SQLite 保存明文会话，使用受控私有目录。单数据目录只允许一个实例。以下 Python 示例可在拥有同一本地令牌的客户端运行，保存 cid 可在重启后继续。

~~~python
import os
from uuid import uuid4
import httpx

headers = {"Authorization": "Bearer " + os.environ["HARNESS_LOCAL_TOKEN"]}
with httpx.Client(base_url="http://127.0.0.1:8787/v1/", headers=headers, trust_env=False, timeout=90) as c:
    persona = c.get("personas").raise_for_status().json()[0]
    cid = c.post("conversations", json={"persona_id": persona["id"]}).raise_for_status().json()["id"]
    print(cid)
    message = {"request_id": str(uuid4()), "text": "你好"}
    result = c.post(f"conversations/{cid}/messages", json=message).raise_for_status()
    print(result.json()["assistant_text"])
    print(c.get(f"conversations/{cid}").raise_for_status().json())
    print(c.get("usage").raise_for_status().json())
~~~

- 会话在创建时保存人格快照、提供方、模型与推理强度。修改人格配置重启后影响新会话。原会话遇到不同模型配置会拒绝继续，不自动更换模型。各人格共享同一用户权限，不从另一会话拼接上下文。
- 发送请求带客户端 UUID，先保存用户输入，然后释放事务并调用模型。相同会话同一请求与相同文本返回已有状态，异文冲突 409。处理中重放返回 202，同会话另一个并发请求返回 409。不同会话可并发。
- 上游失败返回 502 和脱敏错误，不自动重试。重启后未完成的请求标为 interrupted，重放返回 409。先查会话及上游账单，确认后才能以新 ID 重发。仅最近 history_turns 个成功轮次参与后续生成，默认 12。
- Usage 按提供方、请求模型、强度和实际返回模型汇总。metered 为有上游用量的轮数，求和仅含有报告的字段，全部缺失返回 null。缓存与推理为明细，不能再加到输入或输出总计中。模拟回声无真实 Token。M1 不估算美元费用，不执行预算控制。

## 官方 OpenAI Responses API

用户确认项目、模型、费用和出站数据范围后，才在私有副本中替换整个 [chat] 段。下列配置是待核实候选，未验证具体项目可用性。保留 [[personas]]。已有模拟会话不会转发给远端，请新建会话。

~~~toml
[chat]
provider = "openai"
model = "gpt-6.2-sol"
effort = "medium"
max_output_tokens = 1024
history_turns = 12
~~~

由用户通过私有进程环境注入 HARNESS_OPENAI_API_KEY。禁止写入仓库、TOML、命令行参数或聊天。运行时只在 openai 模式读取这个专用变量，不从其他服务、通用 OPENAI_API_KEY、代理配置或 .env 取用。未提供则拒绝启动，服务端不接受客户端修改目标或凭据。模型目标固定为 https://api.openai.com/v1/responses，HTTPX 直接调用官方 REST，关闭自动重定向，不暴露密钥和上游错误正文。只提交人格指令、有限历史与本轮文本，store=false 不能保证供应商零留存。当前不支持流式响应、工具或后台任务。

## 测试与独立构建

~~~bash
uv run --locked pytest -q
uv run --locked ruff check src tests examples
uv run --locked ruff format --check src tests examples
uv build
~~~

uv.lock 锁定本项目运行及开发依赖。源码包包含示例、测试与锁文件。Wheel 仅包含运行时代码和发行元数据。版本独立于 T3。测试使用模拟 HTTP 传输，无需真实 API 凭据。M0 历史证据和 M1 评审记录位于 Monorepo 的 docs 目录，不随包发布。
