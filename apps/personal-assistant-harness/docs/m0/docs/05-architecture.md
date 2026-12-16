# 目标架构、数据与契约草案

以下均为 D，供评审，无已部署接口。核心约束为服务端认证先于检索、模型不能直接写事实或授权、远端执行不占聊天工作槽。

## 边界与执行顺序

~~~text
独立 Web / 后续工作台入口
    │ 私有 HTTPS，同源会话，JSON 命令 + SSE 回放
    ▼
身份与授权 ── 对话 ── 上下文组装 ── 用途配置 / 预算预占 ── 模型适配器
    │           │              ▲                      │
    │           └── 本地事务 ── 记忆与来源              └── 用量核销
    │                 │
    │           SQLite + 加密附件卷 ── 独立删除账本 / 备份
    │                 │
    └── 调度与策略 ── 持久作业和发件箱 ── 通知 / 只读研究 / T3 连接器
                                                        │
                                       T3 自有执行、审批、状态与证据
~~~

- 交互请求持久化后返回受理 ID。每会话串行生成，不同会话可独立取消。后台初始并发 1，前台保留独立并发和预算。长请求、向量计算、网络等待与数据库写锁隔离。自动压缩仅生成派生视图。
- 所有副作用经策略层，模型只读到本轮授权的工具定义。研究上下文标为不可信，禁止获得写工具、Cookie 和个人记忆。只读网关限制目标域、重定向、响应大小与次数，阻止对本地管理地址的访问。输出先存为带链接的发现，用户另行授权后才能新建任务。
- 登录建议使用私有 HTTPS、服务端不透明会话、Secure/HttpOnly/SameSite Cookie，写请求校验来源与 CSRF，设备独立撤销。首次配对本地完成。服务默认回环或私有网络，禁止未认证公网、前端第三方脚本、默认第三方推送。密钥引用留服务端，日志默认只含关联 ID、状态、数值与脱敏原因。
- 个人域按 owner + persona 分区。项目域仅经明确发布的摘要和产物引用，团队按成员 ACL。项目权限不授予私域或订阅访问。跨人格共享须逐项授权。向量、索引、附件、缓存、导出与通知均先按域过滤。成员撤销即撤订、失效缓存与下载授权。第三方已读副本无法保证远程抹除，首次分享需明示。

## 逻辑表与不变量

表名表示责任，可合并实现。ID 为不透明随机标识，时间存 UTC，日历另存 IANA 时区。私有外键带 scope_id，禁止跨域关联。密钥、原文与必要审计元数据分开。

|对象|主要字段及约束|
|---|---|
|principal / device / scope / grant|owner、persona/project/team、subject、resources、actions、expiry、revoked_at、version。拒绝优先，发起者由会话解析|
|persona / revision|active_revision、parent、core_hash、style_delta、interest、source_refs、reason、approved_by。重要变化批准后切换指针，回滚生成新版本。安全规则独立存储|
|conversation / message / source|scope、seq、actor_kind、origin、occurred_at、body_ref、source_event_id、epoch。会话序号与来源事件分别唯一，保留原话或工具凭据引用|
|claim / evidence_edge|subject、predicate、value、kind、confidence、valid_from/to、status、supersedes、source_id、span、epoch。来源多对多，派生项保留传递依赖|
|index_entry / tombstone|scope、claim、index_version、embedding_model、source_epoch。墓碑保留不可逆标识、删除序号和策略，不保留原文|
|goal / plan / task|root、parent、initiator、payer、grant_version、acceptance_hash、state、due、external_binding。任务树根授权不可变，子级只能缩小|
|job / inbox / outbox / checkpoint|dedup_key、payload_hash、state、attempt、next_at、lease_until、fence、cursor、last_error。唯一键含域、操作、对象和版本|
|work_link / decision / artifact|environment、client_session_ref、request_id、thread、run、remote_version、deadline、decision_hash、uri、digest、media_type、size、visibility|
|model_profile / reservation / usage|purpose、account_ref、model、effort、rate_card、request、bucket、root、reserved、settled、input/cache/output/reasoning、status。每次尝试单独记账|
|notification / preference|reason、topic、quiet_window、zone、last_sent、cooldown、snooze、feedback、receipt。每用户每触发实例唯一|

## 人格、长期记忆与遗忘

1. 核心身份只读装载。用户画像、关系、语义事实和具体经历分别有类型与生效区间。当前计划来自任务投影，原始历史单独保存。模型生成、自主研究、工具观测和人类发言分别标源。工具只证明其观测，不能自动证明用户意愿。
2. Dreaming 在有新增证据、达到阈值且预算允许时，以高水位快照产生候选。先校验原文片段位置、主体、否定、时态和引述，再按规范键与相似度聚合。只有可定位的用户明确陈述或用户确认才能升为用户事实。模型猜测保持假设或丢弃。相同证据不加权。新事实替代保留时效，冲突标 disputed 并暂停肯定引用。用户纠正优先。
3. Reflection 输入是实际互动、结果与反馈，只可写待评审差异。可自主形成低风险兴趣和表达偏好，带来源、有效期、可见记录与撤销。身份和重要价值变化须确认。权限、安全、预算不在反思可写集合，数据库写入口也强制限制。回滚后重新构建提示缓存，不越过删除记录。
4. 检索前校验成员权限、persona、有效期、状态和删除版本。词法与语义候选融合后按可信度、近期目标及多样性截断。提示将证据作为数据，无授权效力。生成提交前复查 epoch，删除期间的旧结果丢弃并按需重算。引用点击可回到有权查看的原话。
5. **遗忘**。先把删除操作及随机来源 ID 写入独立、加密、单调递增的拒绝账本并同步持久化，再阻断读写、撤销租约、在主库事务内清除正文或遮蔽相关片段，递归失效摘要、索引、向量、缓存、队列、导出暂存与人格派生项。保留原对话的“忘记该事实”需同时屏蔽来源跨度和作用域内的规范键，不能仅删一行。重建相同事实需用户重新明确授权。中途失败进入隔离，重放删除至完成，成功后才回执。
6. **恢复**。SQLite 在线备份配合附件快照、清单、加密和密钥分离。删除账本另保最新副本与可信序号，备份记录最低水位。旧快照只能导入隔离区，核对哈希、版本、外键及最新账本连续性，重放全部相关删除，再建索引和清除过期作业，先核对外部动作再启用。水位不可信则禁止上线。用户导出按域提供 JSONL、附件和说明，不含凭据。逻辑遗忘不等于 SSD 物理擦除，历史备份按保留期销毁，敏感内容可采用分域密钥销毁。用户自行保留的既有导出不在控制范围内。

## 常驻与主动交互

到期时间、用户事件、任务转移或重新联网触发作业。定时器只唤醒，不生成目标。作业 ready → leased → done / retry_at / dead / reconcile，租约 fencing token 防旧进程写回。用户意图与 outbox 同事务提交，发送后记录回执。重复事件按稳定键去重，非幂等动作回执不明先核对。有限退避、死信可见、人工重放须重验授权。重启补扫过期租约，重复日历按当地日期与时段唯一，漏发合并，过期提醒不补发。

先检查授权、有效期、用户活跃状态、免打扰、频控、去重、预算与可用渠道，临发送前再检查。普通进度只记时间线。待办用模板；复杂重要发现可在有预算时总结。无新事件、已静音、预算不足或无价值时零模型调用。D 建议主动探索默认关，开启后先试每日最多一次非必要联系，可标记“少一点、稍后、停止、恢复”。未批准紧急例外前，免打扰仅写收件箱。

## 应用契约 v0 · 待批准

同源 /v1，JSON UTF-8。所有变更带 Idempotency-Key，绑定认证主体、操作、域、载荷摘要。同键同体复用回执，异体 409。版本写使用 If-Match，过期 412。无权 403，不披露他域资源存在性可用 404。预算拒绝 429 + reason，离线不可受理 503，已持久排队返回 202 + receipt_id。错误含 code、retryable、correlation_id，不返回上游秘密。

|操作|请求与响应|
|---|---|
|POST /conversations/{id}/messages|text、client_message_id → message_id、seq、generation_id。POST /generations/{id}/cancel 单独停止生成|
|GET /events|同源 SSE。按认证域回放 Last-Event-ID，event_id、seq、type、object_id、version、occurred_at、payload。游标过旧返回 reset 并读快照。客户端按版本合并|
|GET /memories 和 /memories/{id}/sources|受限搜索及来源。PATCH 修正，DELETE 指定遗忘范围，返回删除操作与水位。POST /exports、/backups、/restores 分离授权，恢复需二次确认|
|GET /personas/{id}/revisions|显示差异。POST /revisions/{id}/approve 或 /rollback，拒绝后台身份|
|GET /capabilities 和 /tasks/{id}|返回能力、授权缺口和最后同步时间。POST /tasks 提交下述契约。POST /tasks/{id}/cancel 先记取消意图|
|POST /decisions/{id}/responses|request_version、choice、digest。核验真实用户、目标和期限。权限审批只能在受信审批界面完成|
|PATCH /preferences、POST /notifications/{id}/feedback|按类关闭、恢复、稍后或降低频率。GET /usage 按周期、账号、用途、任务聚合，不暴露密钥|

[任务封套示例](../evidence/task-example.json) 为合成数据。服务端从授权记录填入身份、预算与模型，拒绝客户端越权字段。acceptance 每项须关联 evidence 中的 criterion_id、来源、摘要、哈希、状态及复验方式。结果通过结构校验后再核实证据。结构正确不能证明执行成功。
