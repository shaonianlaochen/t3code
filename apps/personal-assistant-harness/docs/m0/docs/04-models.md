# 官方模型、认证、费用与预算

## F · 证据分三层

1. **公开 API**。[Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) 和 [Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) 分别列出 gpt-6.2-sol、gpt-6.2-astra。裸名模型页返回 404，单凭此不能断言 API 端点一定拒绝别名。[推理文档](https://developers.openai.com/api/docs/guides/reasoning) 说明两者拒绝 none，支持值依模型而定。Medium 是推理强度，用户未指定变体。产品技术负责人 Astra 与模型名相互独立。
2. **工作台**。[当前目录筛选结果](../evidence/catalog.json) 仅观测到 Codex 的 gpt-6.2-sol，reasoningEffort 包含 medium，所示默认 low。目录不证明密钥权限，也不证明其他变体全面不可用。未改变本轮模型、强度或账号。
3. **目标 API 项目**。[认证](https://developers.openai.com/api/reference/overview) 接受服务端 Bearer API key 或支持的短期联合身份令牌。[GET /v1/models](https://developers.openai.com/api/reference/resources/models/methods/list) 无凭据实测 401，未见 OPENAI_API_KEY，Vault 为空，一次性只读密钥请求超时。未调付费接口。项目模型授权、可用余额、实际速率、硬限额、缓存权限、medium 请求成功均待核实。[ChatGPT 与 API 独立计费](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)，不能沿用订阅额度推断。

D · 建议把 gpt-6.2-sol + reasoning.effort=medium 作为主对话**待确认**配置，考虑日常场景和标准单价。若用户指 Astra 或当前账号不可见，暂停该配置，等待选择。无自动替代。五个配置 chat、extract、organize、proactive、decision 分别绑定 provider、account_ref、project_ref、model_id、effort、service_tier、max_output_tokens、缓存策略、预算桶、版本和批准记录。Dreaming 与 Reflection 可分开覆盖 organize。允许都指定同一 GPT，未授权用途禁用。将来千千走显式能力协商，不默认转发上下文。

## F · 计费口径与边界

[价格表](https://developers.openai.com/api/docs/pricing) 及两张模型卡的标准短上下文文本价，单位为 USD / 百万 token，采集于 2026-12-16。网页状态和摘要见 [抓取记录](../evidence/web.txt) 与 [摘录](../evidence/excerpts.txt)。未将失败页面作为定价依据。

|模型|普通输入|缓存读|30 分钟写|12 小时写|输出含推理|
|---|---:|---:|---:|---:|---:|
|gpt-6.2-sol|2|0.10|2.50|5|10|
|gpt-6.2-astra|8|0.40|10|20|40|

[缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching) 以 input_tokens_details.cached_tokens、cache_write_tokens 和 cache_write_tokens_details 的 ttl_30m_tokens、ttl_12h_tokens 对账。读写不重叠。普通输入 U = input_tokens − 读 C − 写 W30 − 写 W12。费用 = (U×普通价 + C×读价 + W30×短写价 + W12×长写价 + output_tokens×输出价) / 10⁶ + 单独计价工具等。reasoning_tokens 是输出子集，不二次相加。缺明细记为待核，保守冻结余额。超 272,000 输入时模型卡所述整次请求输入与缓存倍率 2、输出倍率 1.5。批处理、Fast、地区、工具、其他模态另取对应版本费率，未知组合阻断。未假设命中或折扣。

[样例](../evidence/policy.txt) 用总输入 12,000、读 4,000、两种写 3,000/4,000、输出 1,000，费用分别为 $0.0399 和 $0.1596。H · 若每天 50 次同样请求，30 天仅文本分别约 $59.85 和 $239.40。实际请求量、思考输出、工具及缓存分布未知，不能当作账单或授权金额。

[速率说明](https://developers.openai.com/api/docs/guides/rate-limits) 与 Sol 模型页所示 Build 为 5,000 RPM、1,000,000 TPM，Launch 为 10,000 / 4,000,000，Grow 为 15,000 / 40,000,000。均为公开档位，不能当作本项目配额。[项目设置](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform) 区分提醒与可启用的硬限制，执行可能滞后。组织、项目和密钥限制需分别核实。

## D · 预算执行与验证步骤

- 在本地事务中先按最大可收费输入、最贵允许写入、最大输出、工具上界预占，同时检查账户、任务根、用途与周期。整数微美元存账，子任务从同一根预算分割，已用 + 未结算 + 新预占不得超限。禁止后台挤占对话保留额。所有模型路径含重试先过此门。
- 以 provider_request_id 和内部 attempt 唯一结算。断流缺 usage 保留预占，待账单对账，超时不把金额记零。超额时暂停新请求并展示差异。401/403、余额型 429 立即停，速率型 429 按 retry-after 限次退避。已可能执行的写操作不盲重发。预算恢复须有明确周期或用户授权。
- 后续在隔离项目核对匿名化 Limits、余额、硬限和允许模型，用受限服务端凭据查模型列表。获准小额测试后只发合成短句到 Responses，显式模型、medium、store=false、费用上限，无工具，记录状态、请求 ID、实际模型、usage 和速率头。再用同前缀验证缓存明细并与账单核对。模型列表成功不能代替请求成功。
- [数据控制](https://developers.openai.com/api/docs/guides/your-data) 提醒默认滥用监测日志可能保留至 30 天，存在例外。store=false 不等于零留存。自托管仍有推理出站。仅送经批准的最少片段，禁止密钥进 Web、提示词和日志。关闭产品遥测，扩展缓存与高敏资料出站须单独说明和批准。
