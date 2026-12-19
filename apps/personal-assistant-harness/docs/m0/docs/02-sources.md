# 固定源码与许可调查

**F · 2026-12-16 UTC**。以下链接固定到所查提交。[上游清单](../evidence/upstream.json) 记录完整 SHA、tree、提交标题、时间、所取文件的 Git blob 和 SHA-256、运行时和直接依赖。[本地清单](../evidence/local.json) 记录工作台、大肥鱼离线源码与评测库。GitHub 大树完整下载过慢，改取浅层 tree 和所需 blob，按 HEAD 对象 ID 逐文件核对。无上游代码或设计素材并入此仓。

|固定快照|提交日 UTC|根声明、运行环境|直接运行依赖数|测试路径 / CI 路径|
|---|---|---|---:|---:|
|[Waku 53358d9](https://github.com/ShenSeanChen/waku-agent/tree/53358d9ada438ca1239024f695b0dadf74fd377b)|12-16|MIT 分区例外，Python ≥3.11|5|286 / 5|
|[PersonalClaw eec2e9e](https://github.com/PersonalClaw/PersonalClaw/tree/eec2e9e60f98837517571e22a5907be4c3fef3ea)|12-15|MIT，Python ≥3.12 且 <3.14|34|5548 / 31|
|[Letta Code 637c766](https://github.com/letta-ai/letta-code/tree/637c766b96c6d9b946d4bc60b23727a26d10362f)|12-16|Apache-2.0，Bun ≥1.3.2，Node 22/24/26 有补丁下限|25|555 / 23|
|[ScallopBot 107818e](https://github.com/tashfeenahmed/scallopbot/tree/107818eb84de7a83b99c24392e82e6a24fa2676e)|11-17|MIT，Node ≥24|25|288 / 1|
|[OpenClaw 3b7d327](https://github.com/openclaw/openclaw/tree/3b7d3278c8c5f6587c991a877bf9408b83f994b0)|12-16|根 MIT，Node ≥24.16 且 <25 或 ≥26.1|74|24106 / 133|

计数使用根 manifest 的 dependencies，不展开 optional、开发或传递依赖。按 test_*.py 和 *.test/spec.[cm]?[jt]sx? 匹配文件名，CI 为 .github/workflows 下路径数。可含夹具、漏掉非标准命名。只证明测试资产存在。除注明的 Waku 子集，未运行上游套件。近期提交表明近期有变更，不能据此保证维护响应、CI 通过或安全性。本次为复用尽调，未做完整 SBOM、漏洞审计或法律鉴定。

## 1 · Waku Agent

F · 0.1.20，uv.lock。pyproject.toml 列 anthropic、openai、python-dotenv、rich、mcp。waku/db.py 的 SQLite WAL、FTS5 和 waku/alwayson 的 events、worker、outbox、dispatcher 分层，适合学习先持久化再投递。outbox.py:113–142 用唯一键和 INSERT OR IGNORE 拦重，内部 commit，限定外部渠道，并延迟导入 memory.tool_note。memory/__init__.py 又牵入 anthropic 和 tracing。worker.py:45–49 直接依赖模型、记忆与 loop。approvals.py 的 allow/ask、特定渠道身份校验不能作为跨系统授权凭证。memory/consolidation.py 先累计对话，再拆语义和经历，过滤账单等瞬态信息，可经 remember 外发。

F · [隔离测试](../evidence/waku.txt) 直接运行原 test_outbox.py 的五个函数，真实 db、outbox、tool_note，跳过包初始化与 pytest 插件。覆盖重放及首次失败后十秒退避。未覆盖渠道收件后回执丢失。D · 借用测试场景与分层，保留本方事务控制。上游幂等键相同但正文不同会保留首份，本方必须同时比较载荷摘要并报告冲突。

|路径|许可边界与处置|
|---|---|
|LICENSE、一般源码|MIT。复制实质部分需附版权及许可。仅纳入明确许可的文件和依赖。|
|hosted/|[Elastic License 2.0](https://github.com/ShenSeanChen/waku-agent/blob/53358d9ada438ca1239024f695b0dadf74fd377b/hosted/LICENSE)，允许自用和修改，限制向第三方提供实质功能的托管或管理服务，禁止规避许可密钥功能和移除声明。排除。|
|[LICENSE-BRAND](https://github.com/ShenSeanChen/waku-agent/blob/53358d9ada438ca1239024f695b0dadf74fd377b/LICENSE-BRAND)|两处 static/design、标志、docs/brand、Waku 系列名称受单独条款约束。允许在原项目或 Fork 内原样随附；独立产品不取用。|
|两处 static/fonts|SIL OFL 1.1。主树核对三份 OFL 文件。发行时需逐字体核对声明和保留名称。V1 使用系统字体。|

## 2 · PersonalClaw

F · 0.4.5，uv.lock、package-lock.json、flake.lock。aiohttp、websockets、croniter 2.x、numpy、Linux 条件依赖 pysqlite3-binary 等。pyproject.toml 对 cron 版本的语法差异有专门说明。src/personalclaw/memory_formation.py 的 Extract → 确定性 Gather → 批量 Decide 区分新增、更新、替代与忽略。不确定冲突并存，替代保留旧记录。dashboard/memory_write_gate.py 从已认证请求推导写入主体，不单信会话头。proactive/pipeline.py 空清单不调模型，autoexec.py 默认关，检查动作集、每轮上限与预算。acp/permission_authority.py 防止工具自行放宽授权。

F · tests/test_memory_formation.py 和 test_proactive_autoexec.py 是可复查入口。根和所查 bundled-chat、mcp-tools、ollama-models 三个内置应用为 MIT。近期提交涉及 Web 诊断。D · 采用候选裁决和写入主体规则。不能把可恢复的 supersede 当作隐私删除，也不启用自动执行。整体包含仪表盘、代理和应用权限体系，接入会维护两套执行边界。

## 3 · Letta Code

F · 0.34.101，bun.lock、flake.lock。@letta-ai/letta-agent-sdk、letta-client、Ink、React。src/agent/memory-post-turn-sync.ts 组合认证、Git 同步、提示重编译、backend 和子代理，等待上限 8 秒。src/permissions/memory-perimeter.ts 分隔代理目录，memory-post-turn-sync.test.ts 使用临时 Git 仓，另有 perimeter 测试。src/telemetry/index.ts:378–403 的启用判断默认 true，支持 LETTA_CODE_TELEM=0 或 DO_NOT_TRACK=1。未据此推断每种环境都实际上传。近期提交涉及断线交接。

D · 学习身份版本、边界测试和有界同步。Git 历史难满足遗忘，私人记忆不用 Git 存。研究对象是 letta-code，未把独立 Letta 服务端能力和许可外推到此客户端。复制 Apache-2.0 代码需保留许可、相关声明、适用 NOTICE 并标记改动。抽查的三个内置 skill 另标 MIT。

## 4 · ScallopBot

F · README 于 2026-11 宣布维护模式，仍阅读安全报告，新功能和支持有限。package-lock.json，better-sqlite3、OpenAI SDK、Vitest。src/memory/recall.ts 对前台查询限定时延，BM25 与向量结合，过滤来源和有效期。reflection.ts 设计为复合反思后再提炼 SOUL 的两次调用。self-reflection-provenance.test.ts 验证历史助理建议重新归为 assistant/derived。gardener-multi-user-privacy.test.ts、scheduler-durable-task.test.ts 涉及多用户隔离与持久调度。src/proactive/outbound-queue.ts 可用 LLM 合并消息，依赖 Router 等组件。

D · 复用评测思路和来源分类。反思只产出提案，不能重写核心人格。通知先由程序批处理，避免后台额外费用。维护模式提高长期接管成本。

## 5 · OpenClaw、Dots 与本地成果

F · OpenClaw 使用 @agentclientprotocol/sdk 2.1.0、pnpm 锁。docs/tools/acp-agents.md 区分 acpx 调外部执行器及向客户端暴露 Gateway 的 ACP 桥。src/acp/translator.ts 处理网关会话，approval-classifier.ts 区分可执行与控制类工具，control-plane/manager.ts 管理会话实例，manager.accepted-ownership.test.ts 覆盖只取消已接受的具体执行。根 MIT 不扩展到所有插件、图标或第三方包。D · 只采纳会话绑定、取消对象和审批边界，避免另起 Gateway。

F · [OpenAI Dots 产品说明](https://openai.com/index/introducing-dots/) 2026-09-29 发布，12-14 更新展示聊天间的工作、主动提示、授权与动作复核。仅作体验参考，未实测其内部实现。D · 任务详情可查、关键时刻联系、可撤销。多模型选择仍遵守本项目显式授权。

F · 大肥鱼只读离线源码 6d651a7，deploy/dafeiyu-dsh/dsh-hdsi/lib/persona.js 按会话或故事显式绑定并校验 SHA；recall.js 按 story 与 participant 检索、处理中文和相对时间；write.js:281 起按来源事件与参与者构造写入键。11-19 时间线交接记录同事务维护未读和待答，11-27 人格记录强调自然表达及不编造经历。dsh-autonomy 的 README、broker.js 和 scheduler.js 提出独立来源、租约、触发去重、无动作退避、重启待核实。未核实生产启用状态。HDSI 插件主体为 AGPL-3.0，另有 THIRD_PARTY_NOTICES。自主插件未据此推定同许可。D · 只取行为要求，无源码移植、私人样本复制或生产访问。

F · persona-loop-lab 9446167，根 MIT。references/review-rubric.md 分开评自然度与人格一致性，另看空洞、批量套路；scenario-design.md 区分训练、留出、封存。docs/reading-the-numbers.md 的示例为其他虚构角色的模型评审。大肥鱼工作目录所见仅 baseline，未见完整评分轨迹，不将案例分数当作白璃基线。D · 后续用独立合成题和用户许可的样本盲测，不引入现有人格、私聊或 Bot 配置。
