# M0 来源与归档范围

2026-12-16 用户初审通过后，指定以 Monorepo 的 `feature/personal-assistant` 分支、`apps/personal-assistant-harness/` 为工作位置。M0 文档中的独立 Git 仓库和当时尚未批准 V1 的表述反映原评审范围。初审时批准的是同仓、运行时与数据独立、可独立发行的 M1 基础运行时。

[下载 M0 原始评审快照](m0.tar.gz)。归档保留全部 33 个文件、原路径及校验清单。历史探针只用于复核，不参与工作区执行或发行。原始 ZIP 未改动。

- 来源为原仓库 `/workspace/personal-assistant-harness` 的提交 `b00232c264ccdd71c3d0bc82a7d1395dd87f9869`。本仓库 `b3b0133a8` 的 `apps/personal-assistant-harness/docs/m0` 子树与原仓库根树均为 `73e40df316b6e274d6a85ab5a424bca4cb69e504`。
- T3 调研基线为 `57a9ffbf1087bd304b245610a8de9e2e26193ca1`。实施前仅将当时的功能分支快进到 `origin/personal/dual-usage-limits` 的 `bb037a56b0d65726ae5e23d23e378429c32a8592`。探针对历史提交的引用保持不变。

## 校验及查阅

在应用目录执行以下命令。最后一步比较解包结果与历史 Git 树，需要本地保留原提交。

```sh
set -eu
echo 'c7e6a431a6e9abdd325628ce26ecaa94be0c07088782124d2eb6764bd75048f8  docs/m0.tar.gz' | sha256sum -c -
tmp=$(mktemp -d)
tar -xzf docs/m0.tar.gz -C "$tmp"
(cd "$tmp/m0" && sha256sum --check SHA256SUMS)
mkdir "$tmp/original"
git -C "$(git rev-parse --show-toplevel)" archive 73e40df316b6e274d6a85ab5a424bca4cb69e504 | tar -xf - -C "$tmp/original"
diff -r "$tmp/original" "$tmp/m0"
```

在解包目录 `m0/` 下打开 `README.md`。以下为后续文档引用的原始材料。

| 材料               | 归档内相对路径                                  |
| ------------------ | ----------------------------------------------- |
| 需求基线           | `docs/01-prd.md`                                |
| 源码与许可证       | `docs/02-sources.md`                            |
| 架构与遗忘边界     | `docs/05-architecture.md`                       |
| 行为验收           | `docs/08-acceptance.md`                         |
| 参考项目及本地清单 | `evidence/upstream.json`、`evidence/local.json` |
| 原文件校验清单     | `SHA256SUMS`                                    |
