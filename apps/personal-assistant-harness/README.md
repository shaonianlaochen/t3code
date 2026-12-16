# Personal Assistant Harness · M1

单用户本机文字聊天服务，使用 TypeScript 和 Node.js。运行环境为 Linux、Node.js 24.22.3 或更新版本，以及 util-linux 提供的 `/usr/bin/flock`。SQLite 由 Node 内置，启动时检查 WAL 和 FTS5 trigram。无需 Python、外部数据库或运行中的 T3。默认示例只在本机回声，无产品遥测。

## 运行演示

独立发行包解压后进入 `package/`，直接执行 `node demo.mjs`。在已安装工作区依赖的源码树中，从 `apps/personal-assistant-harness/` 开始执行以下命令。

```sh
vp run build
cd dist
node demo.mjs
```

演示只给子进程传入随机本地令牌。它使用临时目录和随机回环端口，发送首条消息，关闭并重启服务，核对历史、重放同一请求，再续聊一轮。两轮均成功且计量轮数为零时通过，退出后清理演示数据。

## 启动本机服务

以下命令在发行包的 `package/` 或构建后的 `dist/` 中运行。将令牌安全传给同一用户的本机客户端，避免粘贴到聊天或日志。示例的白璃是配置实例，可添加不同 ID 的 `[[personas]]`。

```sh
umask 077
home="$HOME/.local/share/personal-assistant-harness"
mkdir -p "$home"
cp -n examples/mock.toml "$home/chat.toml"
export HARNESS_LOCAL_TOKEN="$(node -p 'crypto.randomBytes(32).toString("hex")')"
node bin.mjs --config "$home/chat.toml" --data-dir "$home/data" --port 8787
```

仅监听 127.0.0.1，默认端口 8787。每个接口要求 `Authorization: Bearer <本地令牌>`，令牌至少 32 个可见非空格 ASCII 字符。只允许本机 Host。数据目录保存明文 SQLite 会话，每个目录仅允许一个进程运行。不要将服务暴露到公网。升级前停止旧实例并备份完整数据目录和 TOML，沿用原目录即可读取 0.1.0 的会话。退出使用 Ctrl+C。

| 请求                                | 输入和结果                                                          |
| ----------------------------------- | ------------------------------------------------------------------- |
| GET /v1/personas                    | 返回实例 ID 和名称                                                  |
| POST /v1/conversations              | `{"persona_id":"baili"}`，成功返回 201 和会话 id                    |
| GET /v1/conversations/:id           | 读取创建时的人格名称与全部轮次                                      |
| POST /v1/conversations/:id/messages | JSON 包含 request_id 和 text。每次新发送生成一个 UUID。返回本轮记录 |
| GET /v1/usage                       | 按提供方、请求模型、强度与实际模型汇总                              |

JSON 请求体上限 256 KiB，消息去除首尾空白后为 1 至 16000 个 Unicode 码点。相同请求号和文本返回原状态，异文或同一会话另有请求处理中返回 409。处理中的重放返回 202，成功返回 200。不同会话可并发。修改人格配置只影响新会话。切换提供方、模型或推理强度时，旧会话保留可读并拒绝新发送。

上游失败返回 502 和脱敏错误。重启时遗留请求标记为 interrupted，重放返回 409。无自动重试。结果不确定时请先查历史和上游账单，再决定是否以新 ID 重发。用量只累计有报告的字段，完全缺失返回 null。metered 计有用量报告的轮次。缓存和推理属于明细，不能重复相加。M1 不估算费用或执行预算控制。

## 官方 OpenAI Responses API

仅在确认模型权限、费用和出站范围后，把私有 TOML 的整个 `[chat]` 段替换为以下配置并新建会话。示例模型是待核实候选。

```toml
[chat]
provider = "openai"
model = "gpt-6.2-sol"
effort = "medium"
max_output_tokens = 1024
history_turns = 12
```

只在 openai 模式通过私有进程环境提供 `HARNESS_OPENAI_API_KEY`。缺少专用密钥会拒绝启动。请勿写入仓库、TOML、命令行参数或聊天。服务不加载其他服务的凭据，不自动换账号或模型。请求固定发往 https://api.openai.com/v1/responses，禁用自动重定向，超时 60 秒。提交人格指令、最近成功轮次和当前文本。设置 store=false 仍受供应商数据保留政策约束。

## 工作区测试及独立打包

从应用源码目录执行。工作区使用根目录固定的 Node.js 和 pnpm 版本。构建将运行依赖打入 ESM 产物，生成独立清单、许可证及示例。请整体保留发行目录中的共享代码块。

```sh
vp run typecheck
vp lint src vite.config.ts
vp run test
vp run build
vp run demo
(cd dist && pnpm pack --pack-destination /tmp)
```

测试使用隔离 SQLite 和模拟上游，演示使用本机 HTTP。历史评审与迁移证据保存在源码树的 docs 目录，发行包不含这些资料。
