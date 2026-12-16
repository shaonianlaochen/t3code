# M2 记忆引擎专项架构复盘

2026-12-16 UTC · feature/personal-assistant · 审查对象 2deff7d04，证据基线 692dfc993。[源码对象、原型与输出](M2-memory-engine-evidence.md) · [冻结验收要求](m0/docs/08-acceptance.md) · [独立复审](M2-review-2deff7d04.md)

**建议保留 M1 与现有 SQLite 数据库，停止在各条路径分别打补丁。优先移植 PersonalClaw 的候选仲裁和替换约束，用 HDSI 已验证的来源校验规则约束引文。仅对 M2 写入、失效与恢复做一次有边界的调整。** 查到的候选中，没有一个能在 TypeScript、无 Python、自托管、保留 M1 的条件下直接承担六项职责。该判断限于下列固定快照和路径。M2 维持 BLOCK，本轮未改产品代码。

## 1. 为什么之前的回归通过了，下一次复审仍会失败

[0.2.1](M2-0.2.1.md) 解决过旧会话引用和相同水位不同账本的识别问题。[首次验收](M2-final.md) 随后暴露错误提取、否定未撤回、纠正后重复和跨槽删除残留。[0.2.2 整改](M2-remediation.md) 增加结构化分析、同义词和关联删除，明确删除同义偏好及成长项的对照通过。[独立回放](M2-review-2deff7d04.txt) 仍有 5 个检查点失败，归为以下三个根因。没有将模拟上游结果当作真实模型表现。

| 根因 | 源码和复现 | 对选型的约束 |
| --- | --- | --- |
| 一件事实有多套判定规则 | [identity.ts](../src/memory/identity.ts#L13) 的多值槽由内容生成。PATCH 后值可以变化而槽名不变。[store.ts](../src/memory/store.ts#L88) 先按同义组找到所属记录，随后第 116 行又以字符串核对旧值并静默返回。马铃薯、土豆已合成一个记录和两条来源，用别名更正却仍命中旧值。使用原词的对照会挂起两个值。 | 候选发现可用文本、词典和排序。确定更正对象后，应按同一作用域内的记录身份校验，不能再次用展示文字决定身份。模型不得指定候选集合以外的目标。 |
| 证据文本的复制范围大于删除传播范围 | [证据表](../src/memory/schema.ts#L15) 外键指向单个 claim。[写入](../src/memory/store.ts#L150) 把整个用户轮次存为 quote，只有反馈写依赖。[删除](../src/memory/vault.ts#L166) 清除直接来源，关联轮次仅遮蔽回答。居住地被删后，待确认的进修计划仍携带整句含地名的引文。导出及旧备份恢复各失败一次。 | 每段可导出的证据都要知道来自哪个轮次、哪段原文，能否独立保留。仅删除 FTS、关系边或把轮次标记 forgotten 都不够。不能把一条私人事实的删除扩大成整个人格清空。 |
| 恢复所依据的历史缺少一部分有效性变更 | [撤回、替换](../src/memory/store.ts#L126) 更新主库、上下文和代次。[人工纠正及删除](../src/memory/store.ts#L304) 另写独立账本。[还原](../src/memory/vault.ts#L272) 只能过滤已记入账本的变更。口头撤回风筝偏好和将花茶改为豆浆后，账本摘要均不变，恢复旧快照时旧值各重回 active。 | 必须区分明确遗忘、普通纠正、历史版本。恢复旧值的两例没有调用 DELETE。明确遗忘的正文应不可从受管快照取回。后两类是否完整重放，需约定恢复语义。 |

早期依赖规则的提取错误属于输入判别问题。现在即使分析端返回了正确的更正目标或撤回动作，存储及恢复也可能得出错误结果。继续扩充正则、同义词、向量或提示都不能单独消除这三项根因。既有检索评测的 Recall@5 只评价给定库上的排序，不能证明库中的事实仍然有效。

## 2. 固定版本横向核验

表中“未证实”指所查路径未给出该保证。代码声明、实测结果和采用建议在下文分开列出。只核验 Waku 的本地存储和 memU 该提交实际提供的接口。未将云端能力或旧版宣传推定为当前开源实现。

| 候选 | 事实身份 | 语义纠正 | 版本替换 | 来源关联 | 删除传播 | 备份与恢复 |
| --- | --- | --- | --- | --- | --- | --- |
| 现有 Harness 0.2.2 | 人格、槽、版本 ID | 模型提供值和旧值，校验标准不统一 | prior 和状态，人工确认优先 | 整轮原文、请求、反馈片段 | 同义槽、反馈依赖、索引。跨项引文漏删 | 加密账本可跨库过滤，自动变更覆盖不全 |
| PersonalClaw eec2e9e | 语义键、持有者和来源权限 | 按键、命名空间、关键词和图找候选，按目标裁决 | 同键更新，跨键 superseded_by 和失效时间 | 来源会话，多方确认可变为共享 | 会话清理涉及历史、提及、索引和摘要。可恢复前任 | 合并只导入有效源行，本地同键标记有保护作用。空库缺后来标记 |
| ScallopBot 107818e | 记忆 ID、用户、来源和事件日期 | 相似去重，分类器可给目标 ID | 普通 UPDATES 边允许两条都可搜 | source_chunk、DERIVES、来源集合 | 外键级联删边，派生行可存活 | 会话恢复拒绝覆盖已遗忘会话，目标有专用登记表。普通事实无同等保证 |
| 大肥鱼 HDSI 6d651a7 | 故事、参与者、来源事件防重，事实另有 ID | 称呼区分希望与禁用，通用语义纠正未证实 | 称呼旧项退出 active，可延续无关禁称 | sourceEntryIds、子句引文、角色校验 | 证据可定位，未证实跨项擦除 | 未证实恢复到空库仍能过滤失效历史 |
| Letta Code 637c766 | 文件路径、目录、Git 版本 | 内容编辑与合并 | 文件快照及工作树 | 可定位文档与变更，事实级来源需另给 | 退出投影不代表历史已清理 | Git 可还原旧文本，未证实逐事实遗忘过滤 |
| Waku 53358d9 | 主题与规范化完整内容、行号 | 直接按 ID 更新 | 原行覆盖 | 来源标签，经历另表 | 行删除联动 FTS，未证实关联摘要传播 | 本地事实路径未见独立失效记录 |
| memU cfad6af | 资源、文件、分段 ID 和 track | 以文件增改为提交粒度 | 清单按内容哈希跟踪 | 分段指向文件 | 可按文件清分段，清单差异明确跳过删除 | 已提交标记防重复提交，未证实事实撤回在还原后有效 |
| 补充 Mem0 TS 01e7109 | UUID 与内容哈希 | 推断新增为主，另有按 ID 更新 | 同 ID 更新，历史保存前后值 | 元数据、归属、实体 | 删除向量，旧正文进入历史，实体清理允许失败 | 所查 OSS 路径未证实跨快照过滤 |

## 3. 哪些成熟组件值得带走

**优先移植行为，PersonalClaw。** [memory_formation.py 249–342、399–455、579–653](https://github.com/PersonalClaw/PersonalClaw/blob/eec2e9e60f98837517571e22a5907be4c3fef3ea/src/personalclaw/memory_formation.py#L249) 把找候选、选目标、检验持有者和执行分开。[vector_memory.py 2291–2370](https://github.com/PersonalClaw/PersonalClaw/blob/eec2e9e60f98837517571e22a5907be4c3fef3ea/src/personalclaw/vector_memory.py#L2291) 只允许向存在的替代项失效。[上游测试](https://github.com/PersonalClaw/PersonalClaw/blob/eec2e9e60f98837517571e22a5907be4c3fef3ea/tests/test_memory_formation.py#L67) 可转成 TypeScript 接口验收。推荐保留目标集合约束和用户确认优先权。原实现的无裁决或未知目标可回退 ADD，存疑时可保留双方，Harness 应拒绝自动晋级。不得照搬全表扫描和额外模型调用。先用本地身份与已有检索缩小候选，保持当前出站许可和调用上限，无法安全裁决则待复核。MIT，Python 实现只能提炼局部行为与用例。

[会话级清理](https://github.com/PersonalClaw/PersonalClaw/blob/eec2e9e60f98837517571e22a5907be4c3fef3ea/src/personalclaw/vector_memory.py#L2983) 会删除关联事件、重建向量，并可能恢复失去替代项的旧记录。memory_writes.py 1245–1276 还会处理复述与日摘要。适合借用清理检查项。共享记录、恢复前任及[快照合并](https://github.com/PersonalClaw/PersonalClaw/blob/eec2e9e60f98837517571e22a5907be4c3fef3ea/src/personalclaw/snapshot.py#L1046)不能覆盖本项目的空库恢复要求。

**优先复用来源规则，大肥鱼 HDSI。** 只读离线插件 lib/write.js 281–325、339–373 以来源键和载荷摘要区分重复与冲突。375–434 会停止旧称呼并保留其他禁称，test/memory-tool.test.mjs 157 起有相应断言。该分支限定称呼，不能直接推广为多值喜好。vendor/knowledge-evidence.js 61–124 的子句检查要求来源 ID 在许可集合内、原文确实包含引文、角色可用。双方确认还要核对投递类型、参与者与先后。后者不应成为用户直接陈述的强制条件。机制本身没有解决混合引文擦除。插件及该上游代码受 AGPL-3.0 约束，保持行为参考，不复制源码、私有数据或插件。未执行生产或离线 Bot。

**可直接复用的 TypeScript 有限。** ScallopBot 为 MIT，现有余弦函数已复用。原版 [source-fingerprint.ts](https://github.com/tashfeenahmed/scallopbot/blob/107818eb84de7a83b99c24392e82e6a24fa2676e/src/memory/source-fingerprint.ts) 可稳定表达一组来源 ID，适合确有多来源作业时使用，不能代替事实 ID 或删除记录。当前单轮去重已有唯一键，不建议为此新增模块。[fact-dedupe.ts](https://github.com/tashfeenahmed/scallopbot/blob/107818eb84de7a83b99c24392e82e6a24fa2676e/src/memory/fact-dedupe.ts#L19) 的中文局限见实验。relation-classifier.ts 138、208–218 含截断重试和拆批，不能直接绕过现有预算适配。[db.ts 4942](https://github.com/tashfeenahmed/scallopbot/blob/107818eb84de7a83b99c24392e82e6a24fa2676e/src/memory/db.ts#L4942) 和 scallop.test.ts 246–252 明确保留旧项可搜。session-backup-recovery.ts 208–241 对已有会话墓碑的拒绝条件值得采用，不能推及普通事实和空目标库。

**无收益的替换。**

- [Letta 主仓 8816d3a](https://github.com/letta-ai/letta/blob/8816d3a8516893bfdc0fa14bfb1235226012e295/README.md) 明确指向 Letta Code，旧 V1 服务已归档。Apache-2.0 的 [memory-format.ts](https://github.com/letta-ai/letta-code/blob/637c766b96c6d9b946d4bc60b23727a26d10362f/src/agent/memory-format.ts) 可独立运行，但仅适合文件投影。reflection-memory-v2.ts 读取父级快照，memory-sync.ts 使用 Git、工作树与修复流程。接入完整服务将重复 M1 的运行时并新增一份私人文本历史。
- [Waku 本地事实存储](https://github.com/ShenSeanChen/waku-agent/blob/53358d9ada438ca1239024f695b0dadf74fd377b/waku/memory/semantic/store.py#L87) 和 db.py 26–49 的 SQLite 触发器可以低成本移植，当前已有等效的退役与删除去索引触发器。无需引入并行索引。仅评估主树 MIT 部分，排除 hosted 的 Elastic License 2.0、品牌和字体资产。
- memU 该版本为 Apache-2.0 的 Python CLI。[manifest.py 77–90](https://github.com/NevaMind-AI/memU/blob/cfad6affcf2185f0cb386caf2866ddcda3f68fe6/src/memu/hosts/bridging/manifest.py#L77) 明确忽略已消失文件。lifecycle.py 198–231 在后端提交成功后记录确认，不能处理写确认前崩溃。SQLite 分段仓库 108–128 同时清数据库与进程内列表。Pi 的 TS 扩展第 70 行仍启动 Python。
- 由 Waku 的 mem0_store.py 延伸核验 [Mem0 OSS TypeScript 3.3.1](https://github.com/mem0ai/mem0/blob/01e71093f862b7a76d83384433f7be3a955da06e/mem0-ts/src/oss/src/memory/index.ts#L2067)。Waku 自身调用托管客户端。独立 OSS 包为 Apache-2.0，memory/index.ts 1013–1052 用文本哈希去重，2043–2096 把旧值写入历史，移除实体引用失败只告警。SQLiteManager.ts 依赖 better-sqlite3，utils/telemetry.ts 14–17 默认启用遥测。即使关闭遥测、禁用推断，仍需接管历史清理和一致性，未获得足够替换收益。

## 4. 隔离验证如何影响选择

| 直接运行或分离验证的部分 | 结果 | 判断 |
| --- | --- | --- |
| ScallopBot 原始 TS 去重函数 | 标点变化 Jaccard 为 1，同义改写和马铃薯、土豆为 0。人为给肯定和否定相同向量会判重复 | 相似度只能推荐候选，不能裁决撤回。极端向量不是对真实模型的测量 |
| ScallopBot 原表及关系 SQL | UPDATES 后新旧均为最新。删除来源后关系为 0，摘要仍存在且为最新 | 外键级联只保证关系行清理 |
| PersonalClaw 原语句与等效合并 SQL | 目标保有 A 的删除标记时，旧快照不会覆盖它。空目标库导入后 A 和 B 都有效。单独 upsert A 也能解除标记 | 移植可逆替换，但保留独立于被恢复库的失效依据。未运行上游写入门禁 |
| Letta 原函数、Waku 触发器、Mem0 历史 SQL | Letta 子目录无 MEMORY.md 时不投影。Waku 更新及删除后旧索引无命中。Mem0 删除历史仍存 previous_value | 投影、去索引与抹除正文是三种不同保证 |

## 5. 相同验收范围下的成本

以下是决策估算，单位为一名熟悉本仓库的工程师人日。包含 0.2.x 兼容与合成数据验证，不含等待审批、真实 GPT 费用、外部法律审查或新客户端。区间按四项工作直接相加，并非实测工时或报价。整包替换仍须保留 M1、当前用户管理接口、独立预算、人格边界和旧备份防复活。

| 路线 | 身份与裁决 | 证据与删除 | 迁移与恢复 | 独立验收 | 合计 | 后续维护 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 保留 SQLite，局部移植成熟机制 | 2–3 | 2–4 | 2–4 | 2–3 | **8–14** | 一套运行时。需维护仲裁差异与旧格式兼容 |
| 替换为 ScallopBot 存储和关系层 | 4–7 | 3–5 | 5–8 | 3–5 | **15–25** | 需维护上游关系语义、SQLite 驱动及迁移分歧 |
| 替换为 Mem0 OSS TS | 5–8 | 5–9 | 5–9 | 4–6 | **19–32** | 需联测向量、历史、实体和预算适配，升级要复核遥测 |
| 替换为 Letta Code 文件记忆 | 5–8 | 6–10 | 6–10 | 4–7 | **21–35** | 需管理 Git 历史副本、权限、同步与失效过滤 |

完全保留原状新增成本为零，5 个失败检查仍在。仅修当前样例不能按同一验收口径计价。PersonalClaw、Waku、memU 的 Python 服务不满足约束。HDSI 直接移植超出只读研究授权。以上估算假定旧快照只需阻止失效值自动生效。如必须从旧快照完整重建所有后续新值，需要可恢复的加密变更内容、轮换与遗忘验证，需单独估算。

## 6. 待审批的最小决策

1. **保留边界。** 沿用 M1 会话、Responses、Effect、SQLite、Usage、预算和本地认证。保留 M2 已验证的核心人格版本、审批、中文检索、队列和加密账本。检索结果只作为候选。不上第二个数据库、模型调度器或通用记忆服务。
2. **优先采用上游已有约束。** 按 PersonalClaw 的候选目标集、持有者保护与替换顺序统一处理提取、纠正和撤回。按 HDSI 子句来源规则限制证据范围。用户确认优先，争议退出召回。旧记录缺少可验证分段时，先隔离相关引文，避免重新外发。不要通过硬编码特定中文词解决。
3. **恢复策略建议。** 明确删除必须覆盖正文、相关证据、派生项、索引和导出。普通撤回或替换允许保留可审查历史，但旧快照不能重新将其设为有效。最新可信账本缺失时拒绝恢复。能证明旧值过期却没有新值时保持未知，等待用户确认。选择完整重放则需另行批准存储可恢复正文。
4. **变更前的验收门槛。** 使用已有 26 个检查点作为对照，额外验证未见过的词典别名双向更正、同轮两事实只删其一、多个独立来源部分删除、带撤回或替换的旧快照导入空库、删除中断重启及另一人格隔离。对照已有通过项，不能靠删除全部资料或关闭提取通过。以证据、导出、恢复、检索和下一轮请求体同时为准。真实模型效果仍须独立验收。

本次仅归档复盘和验证证据。等待批准后才进入实施。未调用付费 API，未进入 M3。
