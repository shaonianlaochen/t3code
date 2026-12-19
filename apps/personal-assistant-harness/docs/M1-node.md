# M1 · TypeScript 与 Node.js 迁移验收

2026-12-16 UTC · feature/personal-assistant · 0.1.1 · 等待审批

范围限于 M1 运行时、配置、人格实例、持久会话、Responses 适配、Usage 和最小聊天验证。产品运行、工作区构建、日常测试和独立演示均不需要 Python。旧版只用于本次隔离对照。M2 保持暂停。

[运行与构建](../README.md) · [行为测试](../src/runtime.test.ts) · [演示](../src/demo.ts) · [验证输出与发行包哈希](M1-node-verification.txt) · [旧版评审](M1.md)

## 基线与兼容性

保留 Python 0.1.0 提交 `81ae229fadbf10b7bc64a25a7b7417e896564d19` 和 [旧版验证记录](M1-verification.txt)。从仓库根执行 `git show 81ae229fa:apps/personal-assistant-harness/tests/test_runtime.py` 可对照旧用例。M0 子树及校验清单未变，里面的 Python 探针只作历史证据。原 M0 独立仓库继续保留。

- 配置沿用 TOML、CLI 选项、本地令牌和专用上游密钥。保持五个 /v1 路由、状态、返回字段、会话快照和目标固定。新增 256 KiB 的 JSON 请求体限制，正常消息仍按去除首尾空白后的 16000 个 Unicode 码点校验。超限返回 422。
- 沿用 sessions.sqlite3、user_version 1、原表和索引。启动先独占 sessions.lock，再检查库版本与 WAL，最后在事务中恢复 pending。保留 Linux flock 的文件描述符直至 SQLite 关闭，兼容旧实例的 fcntl.flock。进程启动只调用一次 util-linux，不创建常驻锁服务。
- 新请求在短事务内查重并写入 pending，调用上游期间释放数据库。取消后标记结果未知。进程异常退出的遗留轮次在重启时标为 interrupted。两者均不自动补发。唯一索引限制每个会话至多一个 pending。
- 采用 Node 原生 fetch 的 Effect 客户端，官方 Responses REST 直连，固定目标、显式模型和推理强度，禁用自动重定向，无重试、轮换或降级。60 秒限制覆盖请求与响应读取。统计沿用实际报告值，缺失不按零补齐。

## 复用取舍

本次在 [M0 固定快照和许可证核查](M0-source.md#校验及查阅 "m0/docs/02-sources.md") 上复核 TypeScript 可复用部分。未并入四个外部项目的代码、品牌、服务或运行依赖。未运行它们的完整测试套件。

| 候选与已核事实                                                                                                                                                                                                                                                                                                  | 本次决策                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3 的 [共享 SQLite 客户端](../../../packages/shared/src/nodeSqliteClient.ts) 提供 Effect SQL、写入线程和事务。工作台的 [SQLite 初始化](../../server/src/persistence/Sqlite.ts) 包含专用迁移，[实例锁](../../server/src/serverOwnership.ts) 绑定工作台状态。                                                     | 直接使用共享客户端的 writerWorker 模式，复用 Node 内置 SQLite。独立设置 WAL、FULL 和外键，保留原库与锁语义。隔离 T3 的表、身份、运行进程和用户目录。                    |
| [本地 HTTP 组合示例](../../server/src/cloud/CliTokenManager.ts) 使用 Effect 路由与 Node HTTP 服务。工作区已有 Effect、smol-toml、Vite+、Vitest、共享 TypeScript 配置及 [许可证收集器](../../../scripts/lib/third-party-licenses.ts)。                                                                           | 直接复用 Effect CLI、Schema、HTTP、作用域和测试层、现有 TOML 解析器及构建工具。只实现本项目的契约、会话规则和响应映射。无需第二套 Web 框架、ORM、数据库驱动或工程编排。 |
| [Letta Code 637c766](https://github.com/letta-ai/letta-code/tree/637c766b96c6d9b946d4bc60b23727a26d10362f)，Apache-2.0。usage-cost.ts 通过 Letta APIClient 查询会话和 Agent，对流式 usage_statistics 计价。openai-codex-provider.ts 管理 ChatGPT OAuth 和 BYOK。openai-reasoning-effort.ts 按模型前缀改写强度。 | 即使抽取较小的强度函数，也会引入隐式改写。保持用户原值和单一专用 API 密钥，直接按 Responses 返回值聚合。三个文件已逐一核对 Git blob，见下表。                           |
| [ScallopBot 107818e](https://github.com/tashfeenahmed/scallopbot/tree/107818eb84de7a83b99c24392e82e6a24fa2676e)，MIT，维护模式。src/providers/openai.ts 使用 Chat Completions、默认模型和凭据池，支持在 401、403、429 时轮换。src/memory/db.ts 引入 better-sqlite3 和项目专用记忆、会话与看板逻辑。             | 直接接入会改变请求协议、凭据选择或现有存储边界。沿用失败不切换和并发隔离的验收场景，排除 provider、流式组装器和数据库实现。                                             |
| Waku 53358d9 与 PersonalClaw eec2e9e 的实现依赖 Python。Waku 的 hosted、品牌及字体有独立许可。                                                                                                                                                                                                                  | 仅参考持久化、幂等、来源约束与候选裁决思路。当前仅实现 M1 请求查重和恢复。                                                                                              |

| Letta Code 路径                        | 固定提交下的 Git blob                    |
| -------------------------------------- | ---------------------------------------- |
| src/backend/api/usage-cost.ts          | d0fd342c585b1959b22e7d572369c59d05806008 |
| src/providers/openai-codex-provider.ts | 6c7b198b1559410f8094bc01d0b85f361069c293 |
| src/utils/openai-reasoning-effort.ts   | fa0bd468e1021200df620292bdfeb0609f911eaa |

## 实测结果

1. 仅在现有 pnpm 工作区增加一个 importer，未变更其他依赖版本。离线冻结安装、局部格式、lint、类型检查、18 项测试和构建通过。16 项覆盖原基线，另两项检查旧 UUID 与 Unicode 边界、未来库版本保护。模型、强度和提供方分别修改时均验证拒绝续聊。
2. [构建配置](../vite.config.ts) 生成独立发行目录。共享包没有版本字段，直接在源目录运行 pnpm pack 无法解析 workspace 协议。改为从 dist 打包，依赖编入 ESM，随包带 T3 许可及第三方声明。压缩包在空目录解压后使用清空环境的 Node 26.13.1 和 24.22.3 各运行一次。两次均启动两个短时回环进程，核对首轮、重启、原样重放和第二轮。均为两轮完成、零计量，Token 为 null。另在空客户端用 npm 离线安装成功。
3. 对照实验以 [旧版记录](M1-verification.txt) 中同一 SHA-256 的 wheel 为基准。使用独立临时目录、随机本机令牌、示例配置和端口 0。旧版创建会话并发送首轮，停止后启动发行包读取并续聊，再停止并由旧版读取两轮。两个方向各比较八组 HTTP 状态和完整 JSON，均一致。包括人格清单 200、无认证 401、未知人格 404、历史 200、原请求重放 200、同号异文 409、空消息 422、Usage 200。在每个版本持锁期间另一个版本启动均失败。最终只读执行 PRAGMA integrity_check 返回 ok。
4. 上游通过注入模拟 fetch 验证消息、指令、目标、强度、用量、响应中断、脱敏和无自动重试。另用隔离的合成环境只提供通用密钥占位符，缺少专用密钥时 CLI 退出码为 1，未创建数据库。

## 验收限制

没有使用真实 OpenAI 凭据或发起付费调用，模型权限、费率、配额、真实缓存和延迟仍未验证。独立发行仅在 Linux x64 验证，依赖 /usr/bin/flock。未测试 Windows 原生运行、全仓构建或生产环境。跨版本实验只使用合成模拟对话。

[后续专项验收](M1.md#后续专项验收未纳入-m1) 仍包括中文记忆检索、授权和额度继承、工作台认证与事件接口。FTS5 临时建表仅验证环境。未实施 M2、Dreaming、Reflection、主动研究或工作台接入。
