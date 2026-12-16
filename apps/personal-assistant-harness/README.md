# Personal Assistant Harness · M2

单用户本机文字聊天服务，使用 TypeScript 和 Node.js。运行环境为 Linux、Node.js 24.22.3 或更新版本，以及 util-linux 提供的 `/usr/bin/flock`。SQLite 由 Node 内置，启动时检查 WAL 和 FTS5 trigram。无需 Python、外部数据库或运行中的 T3。默认示例只在本机回声，无产品遥测。

## 运行演示

独立发行包解压后进入 `package/`，直接执行 `node demo.mjs`。在已安装工作区依赖的源码树中，从 `apps/personal-assistant-harness/` 开始执行以下命令。

```sh
vp run build
cd dist
node demo.mjs
```

演示只给子进程传入随机本地令牌。它使用临时目录和随机回环端口，发送首条消息，关闭并重启服务，核对历史、重放同一请求、通过“单车”检索“骑自行车”并核对来源，再续聊一轮。两轮均成功且计量轮数为零时通过，退出后清理演示数据。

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

仅监听 127.0.0.1，默认端口 8787。每个接口要求 `Authorization: Bearer <本地令牌>`，令牌至少 32 个可见非空格 ASCII 字符。只允许本机 Host。数据目录保存明文 SQLite 会话，每个目录仅允许一个进程运行。不要将服务暴露到公网。升级前停止旧实例并备份完整数据目录和 TOML，沿用原目录即可读取 M1 会话。退出使用 Ctrl+C。

| 请求                                | 输入和结果                                                          |
| ----------------------------------- | ------------------------------------------------------------------- |
| GET /v1/personas                    | 返回实例 ID 和名称                                                  |
| POST /v1/conversations              | `{"persona_id":"baili"}`，成功返回 201 和会话 id                    |
| GET /v1/conversations/:id           | 读取创建时的人格名称与全部轮次                                      |
| POST /v1/conversations/:id/messages | JSON 包含 request_id 和 text。每次新发送生成一个 UUID。返回本轮记录 |
| GET /v1/usage                       | 按提供方、请求模型、强度与实际模型汇总                              |

JSON 请求体上限 256 KiB，消息去除首尾空白后为 1 至 16000 个 Unicode 码点。相同请求号和文本返回原状态，异文或同一会话另有请求处理中返回 409。处理中的重放返回 202，成功返回 200。不同会话可并发。修改人格配置只影响新会话。切换提供方、模型或推理强度时，旧会话保留可读并拒绝新发送。

上游失败返回 502 和脱敏错误。重启时遗留请求标记为 interrupted，重放返回 409。无自动重试。结果不确定时请先查历史和上游账单，再决定是否以新 ID 重发。用量只累计有报告的字段，完全缺失返回 null。metered 计有用量报告的轮次。缓存和推理属于明细，不能重复相加。当前不估算费用或执行预算控制。

## M2 记忆和成长

一个数据目录、令牌和进程对应一个可信用户。每个人格按配置 ID 独立检索。不要给不同用户共享令牌，也不要把已使用的 ID 分给另一个人格。修改实例名称或指令只影响新会话的核心快照，沿用 ID 会保留该实例的记忆。同时运行多个用户时，分别使用私有目录、令牌和端口。

新完成的对话会触发本地 Dreaming。它只提取可定位的中文直接陈述，例如“我住在杭州”“我的姐姐叫小雨”“我以前喝咖啡，现在喝茶”。支持部分固定句式和少量明确的同义表达，不推断缺失事实。冲突暂停引用，纠正优先。检索使用中文分词、双字、FTS5 和 Chinese Open Wordnet 词义向量。词表外的转述可能漏召，检索结果可按 ID 查看原话。

Reflection 只接受有限的真实反馈。例如在两次交流中分别说“我喜欢你用短句回答”“请继续用短句回答”，或者“我喜欢和你聊天文”“我们可以多聊天文”。它会提出一项表达习惯或兴趣变更。批准后生效 90 天，撤销保留变更记录。核心身份、授权与预算无法通过此入口改写。后台整理和反思均不调用模型。

模拟模式可直接测试记忆接口。官方模式默认只发送 M1 的当前会话上下文。要允许把同一人格跨会话检索结果和已批准偏好发给模型，由用户在私有配置中加入下列设置。该设置控制额外上下文的出站，不关闭本地整理。

```toml
[memory]
share_with_model = true
```

下表的相对路径均位于 `/v1/personas/{人格ID}/`，沿用本地认证。无参数的 POST 传空对象 `{}`。管理写入由本机用户发起。

| 请求                                    | 用法                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| POST dream                              | 等待当前持久队列排空，供复验使用。正常情况下自动唤醒                                                                                 |
| GET memories                            | 查看记录、状态、前序 ID、创建和结束时间                                                                                              |
| POST memories                           | 显式添加独立手记，例如 `{"kind":"goal","slot":"阅读","value":"本月重读论语"}`。支持 fact、goal、relationship、preference、experience |
| POST search                             | 例如 `{"q":"单车"}`。最多返回五条有效记忆                                                                                            |
| GET memories/{id}/sources               | 查看来源时间、会话、请求号和原话，人工手记的会话为空                                                                                 |
| PATCH memories/{id}                     | 例如 `{"value":"南京"}`。生成已确认的新记录并结束旧版本                                                                              |
| DELETE memories/{id}                    | 遗忘整个同名记忆项及其版本，遮蔽来源轮次和受影响的后续回答。返回最新账本摘要 head                                                    |
| GET revisions、GET reflection-denials   | 查看人格变更及受保护字段的拒绝记录。用 claim 查询来源                                                                                |
| POST revisions/{id}/approve 或 rollback | 批准、拒绝未决提案或回滚已批准变更                                                                                                   |
| GET export                              | 按人格导出 JSON，含记忆、证据及变更历史。导出文件由用户保管                                                                          |
| POST backups                            | 生成本机加密逻辑备份，返回 id、head 和水位                                                                                           |
| POST restores                           | 在空人格记忆库中恢复，传 `{"id":"备份 UUID","head":"最新账本摘要","confirm":true}`                                                   |

### 备份与遗忘

- 升级会把数据库版本从 1 提升到 2，保留旧会话，不自动提炼升级前的对话。回退旧程序需使用升级前的独立副本。请勿用旧库覆盖当前数据或删除账本。
- 逻辑备份只包含指定人格的记忆、证据和变更。完整的原始聊天、配置和 Usage 仍在原目录。服务生成的 `memory-vault/{id}.backup` 和 `ledger` 使用 AES-256-GCM，本机密钥在 `memory-vault/key`。本地数据目录及管理员必须可信。离机备份时密钥与密文分开保管，单独保存并及时更新最新账本和 head。可通过新建备份重新取得当前 head。
- 在新私有数据目录中，启动前将原 key、最新 ledger 和目标备份置于权限 0700 的 memory-vault 子目录，文件权限 0600。用相同人格 ID 启动，调用 restores。只接受本机目录中的备份 ID，不接受任意路径。重建索引时跳过已删除或快照后被纠正、审批或撤销的项。密钥、账本、摘要或密文校验失败时停止恢复，不覆盖现有记录。全部介质连同外部凭据同时被回滚时，单机无法判定外部最新水位。
- 遗忘会阻止后台重新写入同一规范项。它不承诺物理擦除、识别所有不同措辞的独立消息、删除既有导出或抹除已发给上游的数据。回答关联按历史依赖保守传播，可能遮蔽后来与该项无关的回复。

### 本机运行边界

Linux 的 `/usr/bin/flock` 用于本机单目录互斥，未验证网络文件系统、Windows 和 macOS 原生服务。256 KiB 上限适用于本地读取的 JSON 请求体，包含编码和字段，超限返回 422。该限制不约束响应、磁盘备份文件或官方 API 出站载荷。手记内容及查询各最多 512 个 UTF-16 代码单元。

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
vp run evaluate
vp run build
vp run demo
(cd dist && pnpm pack --pack-destination /tmp)
```

测试使用隔离 SQLite 和模拟上游，演示使用本机 HTTP。历史评审与迁移证据保存在源码树的 docs 目录，发行包不含这些资料。
