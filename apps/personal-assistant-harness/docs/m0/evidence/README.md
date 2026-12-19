# 证据索引与独立复核

采集日为 2026-12-16 UTC。仅存脱敏结果与内容指纹，未归档密钥、生产数据、第三方完整源码或私人记忆。SHA-256 清单覆盖除自身和 Git 内部文件以外的交付物。

|证据|性质与复验|
|---|---|
|[upstream.json](upstream.json)、[local.json](local.json)|固定 commit、tree、抽样文件的 blob 与 SHA-256。公开仓从固定 GitHub URL 获取提交。对每项运行 git rev-parse COMMIT:PATH 比对 blob，git show COMMIT:PATH 管道给 sha256sum 比对文件。原始 tree 路径统计规则见调查报告。私有仓仅在已有授权工作区读取列明的源码和文档|
|[web.txt](web.txt)、[excerpts.txt](excerpts.txt)|依次为代号、HTTP 状态、最终 URL、响应体 SHA-256、字节数，末行是无凭据 API 回应。摘录按同一代号索引。000 为连接未完成，404 为该地址未找到，均不作成功证据。网页会变化，重抓可比对摘录和新价格，不要求动态页面哈希长期相同|
|[catalog.json](catalog.json)、[environment.txt](environment.txt)|只读目录与环境命令输出，SDK 账号、用户、父线程等已略去。宿主旧档案按文件指纹定位，不从容器配额推导宿主容量|
|[t3.txt](t3.txt)|[脚本](../probes/t3.sh)、[契约及权限](../probes/t3.mjs)、[发起参数](../probes/launch.mjs)。依赖来自另一已有安装，Effect 4.1.6 含其工作区补丁、remark-parse 11.0.0、remark-gfm 4.0.1、unified 11.0.5。源码来自固定 Fork 的 git archive。只在临时目录内链接库，未启动服务器|
|[waku.txt](waku.txt)|[脚本](../probes/waku.py)。固定提交的三个模块和测试 AST，保留五个原测试函数及两个助手，以手工数据库夹具执行。未运行包初始化、pytest 插件、渠道或完整应用。只对已审查的固定提交执行|
|[memory.txt](memory.txt)、[recovery.txt](recovery.txt)、[policy.txt](policy.txt)|[记忆](../probes/memory.py)、[崩溃恢复](../probes/recovery.py)、[费用与规则](../probes/policy.py) 均为合成案例。策略函数只表达预期。负对照 PASS 表示成功复现风险。计时受共享 CPU 和同时下载影响，不作容量承诺|

## 本地复跑

从独立归档仓库根目录执行。基础探针仅需 Python 3.13.5 和包含 FTS5 trigram 的 SQLite 3.46.1。完整重放另需 Node 24.22.3、Bash、Git、上述依赖和含该固定提交的 Waku 本地仓库。复核者可在独立临时环境按 upstream.json 的提交读取 Waku，禁用自动取最新版本。

~~~bash
sha256sum --check SHA256SUMS
python3 -B probes/recovery.py
python3 -B probes/memory.py
python3 -B probes/policy.py
bash probes/t3.sh /workspace/t3code-personal-assistant /workspace/t3code
python3 -ISB probes/waku.py "$WAKU_REPO"
bash probes/recheck.sh "$WAKU_REPO" /workspace/t3code-personal-assistant /workspace/t3code
~~~

[复查脚本](../probes/recheck.sh) 创建临时目录，逐组比对保存输出，只排除热读耗时。版本、数据库字节数变化会产生 diff，须检查原因。复跑不需要服务、账号或外网。上游若仅有 partial clone 且缺 blob，应先补齐所列文件。首次采样和完整复跑都通过。
