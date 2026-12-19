# 工作台接入可行性与原型

**结论 D** · 首选外部 OAuth MCP 客户端。以顶层线程作为独立任务，在本地维护映射和进度订阅。只读发现可进入后续联调。跨层预算、权限审批、团队归属和可信产物获取存在缺口，不批准直接开放写入。

F · 所查 T3 Fork 为 57a9ffbf1087bd304b245610a8de9e2e26193ca1，工作目录与运行中服务器不保证同版。下表路径相对该快照。来源见 [local.json](../evidence/local.json)。实时只调用当前会话的只读能力目录，未创建、运行或取消真实任务，未获取外部 OAuth 令牌。

|需求|已核验机制与源码定位|可行范围和缺口|
|---|---|---|
|私有认证|docs/internals/04_environment-auth.md:51，apps/server/src/auth/McpOAuth.ts:637，/mcp 使用 OAuth PKCE，外部 mcp-client 有独立受众|优先只读。写入另授窄模式。不得把 MCP 令牌当通用 WS、文件或管理员令牌|
|项目与能力|apps/server/src/mcp/toolkits/project/handlers.ts:545 的 t3_project_list，orchestrator/handlers.ts:16 的 orchestrator_capabilities|按环境查询并缓存带时间戳快照。未核到等价的完整团队目录、角色归属与额度委托，需用户确认的团队映射或可信服务|
|委派|orchestrator/handlers.ts:23–43 的 delegate_task、task_status、task_cancel 走 actsAsCaller。McpToolAccess.ts:159 及 McpInvocationContext.ts:317 要求 thread|外部凭据不能冒充父线程。使用 project/tools.ts:131 的 t3_thread_launch，项目、标题、消息、显式 modelSelection、模式、clientRequestId 和 outputSchema。顶层线程不自带原委派链|
|幂等|project/handlers.ts:185–194、232–297 由 namespace 与 key 生成命令 ID，已有线程重放原模型。OAuth namespace 含 client.sessionId|同环境同会话同载荷才可按原键重试。异载荷本地先拒绝。重授权换 session 后键空间变化，不能盲重发|
|进度与结果|packages/contracts/src/orchestratorMcp.ts:446–550、582–617，OrchestratorMcpService.ts:3703–3812|t3_thread_read 取 activity/messages，按 nextPosition、hasMore 翻页，截断用 itemId/textOffset。t3_thread_wait 绑定 runId、有界等待，可要求 untilOutput、untilDelegatedWorkSettled。关注 resultRun。超时非失败|
|追问与审批|thread/handlers.ts:265–300 只列 user_input，thread/tools.ts:133 明示不能审批|t3_pending_request list/read/respond 只答问题。敏感授权在原生 T3 复核并由可信状态回执确认。若无法读到结果则保持待核实，不能用发送“同意”代替|
|取消|orchestrator/handlers.ts:232，contracts 中 ThreadInterruptInput/Result|t3_thread_interrupt 绑定 runId 和独立键。stop=true 会扩大至当前运行、队列及关联工作，不作默认。interrupt_requested 仅是请求，no_active_run 仍须查最终结果|
|证据与产物|outputSchema → t3_thread_wait.output。attachment/tools.ts:34 为上传准备|要求 criterion、来源、摘要、哈希与复验步骤。未证实外部通用下载权限。授权只读产物服务或原生查看，禁止信任任意本地路径或未校验链接。结果缺证据则待验收|
|调度与恢复|docs/internals/01_architecture.md:35–46，EventSink 事务提交事件、投影、回执和 outbox，EffectWorker 提交后执行|日志回放窗口有限，丢失提供方进程的效果可能退役。保存任务意图与映射，不能保证断点继续模型推理|
|Peer|docs/internals/05_remote.md:24–46，peer/RemoteDelegation.ts:306–394，T3-Mode-Limit 取更窄权限，非全权限链接有 linkOrigin|用于 T3 环境之间。外部 Harness 不仿冒 Peer，不假定享有专用线程流或相同隔离。模式继承不能证明付款方继承|
|ACP 与 A2A|packages/provider-acp/src/server/AcpSessionRuntime.ts:2506、2673、2897 管理 new/cancel/prompt。[A2A 规范](https://a2a-protocol.org/latest/specification/)|ACP 留在提供方层。A2A 将 capability、task、conversation、artifact 映射到 Agent Card、Task、contextId、Artifact，保留 input-required/auth-required。授权与预算另验，V1 不部署第二套协议栈|

## D · 最小连接器协议

1. Discover 取得环境、项目、模型能力、权限上限和版本，显示实际可用性。项目映射须由真实主体授权。连接器存 session 引用，令牌与授权上下文不进入提示。
2. Submit 检查本地任务封套、授权、期限与根预算。明确 instanceId、model、options、runtimeMode 和 interactionMode，防止继承项目默认值。若远端无法绑定发起者的可核验账户、强制根预算、禁用未授权子委派或拒绝能力扩大，则状态 blocked，不发送。提示里附预算说明不构成执行控制。需后续验证工作台已有策略，缺失则单独提案审批，M0 未改工作台。
3. 任务摘要与验收条款放入经脱敏的 message，传 outputSchema，保留本地原封套。记录回执 environment、threadId、runId、link、modelSelection。若回执偏离授权立即冻结、按批准范围请求停止并报告。远端拒绝或不可用不触发自动换模型。
4. Follow 仅对未终结任务有界等待和增量读。游标与消息同事务，按 itemId、updatedAt 及摘要合并更新，定期读尾页和运行快照，处理原位置状态变化。订阅为 Harness 对 Web 的持久事件流，未验证 T3 向普通 MCP 客户端推送。网络恢复后先读快照补缺，禁止把远端 position 当成本地连续序号。
5. 路由只保留必要进度索引和脱敏审计，原始日志由项目侧归档。Neon 看项目摘要，Astra 接技术事项，助理只看用户需决定或重大结果。专业角色不可用时留在项目待办，允许直访，不自动唤醒或替换模型。协议可由其他已授权入口直接使用。
6. 任务状态 queued → submitting → accepted → running ⇄ waiting_input / waiting_approval → verifying → succeeded。异常转 failed、reconcile 或 blocked。取消先 cancel_requested，再按远端终态记 cancelled 或真实完成。受理前撤销不外发，发送中状态不明先查证。结算发生在实际用量确认后，不能因为取消而全额释放。

## F · 证据分级与局限

- [目录](../evidence/catalog.json) 是当前线程内的真实只读结果，只有功能标志和匹配项。不能外推外部 OAuth 权限。
- [T3 探针](../evidence/t3.txt) 从固定提交导出到临时目录，以已有 Effect 4.1.6 运行真实 Read/Wait/Send/Interrupt Schema，另从项目工具中原样抽取 Launch 参数声明，验证正反例。直接执行 requireThreadScope 与 clientModeCeiling，外部被拒，内部合成对照通过，权限只收窄。额外 chargeTo 字段由探针严格解码拒绝，不能据此断言线上解析一定拒绝。未运行完整 handler、网络认证与 T3 服务。
- [离线故障试验](../evidence/recovery.txt) 两个临时 SQLite 文件模拟两端，子进程硬退出，覆盖提交前崩溃、离线、受理丢回执、同会话重放、换会话暂停、乱序和重复。远端唯一约束是模拟假设。只证明恢复算法的局部可行性。
- [记忆试验](../evidence/memory.txt) 10,002 行合成短文本，FTS5 trigram，先预热一次再测 100 次，单机热读 p95 分别 1.376 与 26.065 ms，主库 1,589,248 字节。过滤域、拒绝 assistant、旧快照复活和重放墓碑均有断言。仅测试单层来源删除与本地合成查询，未测真实语义、多跳删除、压力或磁盘灾备。
- [策略试验](../evidence/policy.txt) 是规则示例，包括付款主体、来源、权限、预算、模型及通知抑制的正反例。无服务端强制执行证明。外部 OAuth 真机、服务重启、审批、子任务计费、真实通知和下载测试仍为后续门槛。
