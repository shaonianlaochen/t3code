# M0 来源与归档范围

2026-12-16 用户初审通过，指定以 Monorepo 的 feature/personal-assistant 分支、apps/personal-assistant-harness/ 为后续工作位置。这里保存 [M0 原始评审包](m0/README.md) 的完整快照。历史文档中的“独立 Git 仓库”和“未批准 V1”描述当时的范围。当前以同仓、独立运行时、独立数据和独立版本发行继续，仅批准 M1 基础运行时。

- 原仓库 /workspace/personal-assistant-harness 保留，提交 b00232c264ccdd71c3d0bc82a7d1395dd87f9869。
- 原始根 tree 和本分支 docs/m0 子树均为 73e40df316b6e274d6a85ab5a424bca4cb69e504，含校验清单共 33 个文件。原始 ZIP 未改动。
- T3 调研基线为 57a9ffbf1087bd304b245610a8de9e2e26193ca1。实施前仅将当前功能分支快进到 origin/personal/dual-usage-limits 的 bb037a56b0d65726ae5e23d23e378429c32a8592。保留原探针对历史提交的引用。
- 在应用目录运行以下命令可独立校验。请勿对历史快照做格式化或将其纳入发行包。

~~~sh
git rev-parse HEAD:apps/personal-assistant-harness/docs/m0
(cd docs/m0 && sha256sum --check SHA256SUMS)
~~~
