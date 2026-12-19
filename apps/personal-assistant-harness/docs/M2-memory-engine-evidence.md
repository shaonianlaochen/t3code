# M2 记忆引擎专项复盘 · 源码与实验记录

2026-12-16 UTC。对应 [架构复盘](M2-memory-engine-review.md)。当前 Harness 提交 692dfc993501534da875bc76ea69f1512e4184dc，应用 src 树 8b66b48be4ca0d277832667bdecced860bc0054c，等同于 2deff7d04。复用 [独立复审的原始记录](M2-review-2deff7d04.txt)，未重做已通过的产品测试。

## 取证范围

- 优先使用 M0 本地 Git 工作树、[归档对象清单](M0-source.md#校验及查阅 "m0/evidence/upstream.json")、[本地清单](M0-source.md#校验及查阅 "m0/evidence/local.json") 与 M2 已有的 memU 树。稀疏快照中缺少的文件按固定 Git blob 补读。另查 Letta 主仓的源码位置，以及 Waku 适配器提及的 Mem0 对应的 TypeScript OSS 版本。文件表列出本轮核对的 57 个文件，第二列均相对各组根目录。逐个比对本地文件的 Git 对象 ID 和快照记录。表中 HDSI 路径以离线仓库中的插件为根，未访问 Bot、生产配置、用户数据或人格资料。
- 未克隆、安装依赖、启动服务或调用模型。仅在独立临时目录使用 Node 24.22.3、内置 SQLite 3.54.1 与合成数据。未运行 Python、上游全套测试、网络适配器或 HDSI 代码。没有把参考源码作为运行时依赖。
- ScallopBot 的去重和指纹、Letta 的路径判定直接运行固定版本原函数。加载钩子仅将去重文件的 embeddings.js 指向同版 embeddings.ts。相同向量用手工构造的极端值，检查控制流，不推断实际模型相似度。
- SQLite 实验从上游文件按行读取表、触发器及语句。ScallopBot 只取两张表、关系插入及主表删除。Waku 只取事实表和 FTS。PersonalClaw 只补齐语句所需列，以相同列集重现快照合并 SQL。低层 upsert 没有经过调用方的写入授权与仲裁。Mem0 只取历史表及插入语句。结果只证明 SQL 语义，不证明上游整套应用一定触发该行为。
- 共运行三次（含从本页提取脚本复跑），输出逐字节一致。SQLite 外键检查为空也不能证明派生文本已删除。

## 输出

```text
Scallop.duplicates {"a":"我爱滑冰","b":"我爱滑冰。","syntheticEqualVectors":false,"jaccard":1,"duplicate":true}
Scallop.duplicates {"a":"我爱滑冰","b":"我喜欢滑冰","syntheticEqualVectors":false,"jaccard":0,"duplicate":false}
Scallop.duplicates {"a":"我偏爱马铃薯","b":"我偏爱土豆","syntheticEqualVectors":false,"jaccard":0,"duplicate":false}
Scallop.duplicates {"a":"我喜欢滑冰","b":"我不喜欢滑冰","syntheticEqualVectors":true,"jaccard":0,"duplicate":true}
Scallop.fingerprint {"a":"[\"a\",\"b\"]","b":"[\"a\",\"b\"]"}
Scallop.UPDATES ["new","old","summary"]
Scallop.afterSourceDelete {"current":["new","summary"],"links":0}
Letta.v2 {"core":true,"child":true,"noIndex":false}
Waku.afterUpdate [0,1]
Waku.afterDelete 0
PersonalClaw.retire [{"key":"A","is_deleted":1,"superseded_by":"B"},{"key":"B","is_deleted":0,"superseded_by":null}]
PersonalClaw.mergeWithLocalMarker [{"key":"A","is_deleted":1,"superseded_by":"B"},{"key":"B","is_deleted":0,"superseded_by":null}]
PersonalClaw.lowLevelUpsert [{"key":"A","is_deleted":0,"superseded_by":null},{"key":"B","is_deleted":0,"superseded_by":null}]
PersonalClaw.mergeIntoEmpty [{"key":"A","is_deleted":0,"superseded_by":null},{"key":"B","is_deleted":0,"superseded_by":null}]
Mem0.history [{"action":"DELETE","previous_value":"synthetic","is_deleted":1}]
SQLite.foreignKeys []
```

## 源码定位

每组首行给出仓库与提交，后续为 Git blob 与文件路径。依据公开仓库、提交、路径可直接定位文件。许可证沿用 [M0](M0-source.md#校验及查阅 "m0/docs/02-sources.md") 和 [M2](M2.md) 调查，额外核对 Mem0 的 Apache-2.0 声明。这里不分发第三方源文件。

```text
PersonalClaw/PersonalClaw @ eec2e9e60f98837517571e22a5907be4c3fef3ea
55cff2126b7ae381e7e7b2881c9f6868a7642d9f src/personalclaw/dashboard/chat_forget.py
777600ded52c675296341d4c35d1bf46e38224e5 src/personalclaw/durability/db_merge.py
6ed4b3a1a015e8f4a9f4169c11d834e7ac91e354 src/personalclaw/durability/restore_engines.py
ad3371eb9b6dd40b518255f3c0de11a4f11250b5 src/personalclaw/durability/restore_items.py
c983494b2df0a4384ef38c040565d619cfa444b9 src/personalclaw/durability/service.py
d92474b9ce1a6934d339414a2caf0698b4bd582c src/personalclaw/memory_formation.py
eca51c7c0f6f5b67cf9b12d32b7f6afaadf00f83 src/personalclaw/memory_record.py
540c5a68c9ff2bb5868bf7a550e55abe85b8a84c src/personalclaw/memory_writes.py
885f27be6b6255d0757639ceef2132265ff3d9b3 src/personalclaw/snapshot.py
77b436cf8782b4380dcd115d6c1dd764eaf0fc1f src/personalclaw/vector_memory.py
f5332e8baaf84a4d7696c367f9792433ff34c9dd tests/test_memory_formation.py

letta-ai/letta-code @ 637c766b96c6d9b946d4bc60b23727a26d10362f
d951870712c6d804c1bc66a18fa7f535a5cc677c src/agent/memory-filesystem.ts
62e53080848e1a98ba3722d852d7a21fde1e8594 src/agent/memory-format.ts
87f3b7116d2814d7e0305012e755d9c2602f817b src/agent/memory-operation.ts
65ecde4d27e5b3bb869de1bda074d0b73579f1cd src/agent/memory-scanner.ts
e861d12b365553d12b6043830272900f9771d5d3 src/agent/memory-sync.ts
25a7e0b41bc06b905022068dfed81c900d6570e0 src/cli/helpers/reflection-memory-v2.ts

tashfeenahmed/scallopbot @ 107818eb84de7a83b99c24392e82e6a24fa2676e
d62a382208f1bc76b67eb83e3eb6982452e0520e src/memory/db.ts
6f5fe40e3263d757b2cdb9e08a0575d4e04a1aae src/memory/embeddings.ts
8d55efe6ee64ebd54891e494200c1c29797ddb8c src/memory/fact-dedupe.ts
033046cda6dd908c136b4c3959090fc394ef7da2 src/memory/fact-extractor.ts
a6611b9dd712cffecc24ab0bbe9599ba57c82358 src/memory/relation-classifier.ts
79c3e9985fbd6e603e87a925b52e93f2f5a0896d src/memory/relations.ts
6e41bf84e3ff1d3ae0205848e19191294ef5047c src/memory/scallop-store.ts
9f0ed182443c86300c44faed8d0b7581dfc8a7cd src/memory/scallop.test.ts
996b75988d509387a9df3e54f6ff0d86dc311a9e src/memory/session-backup-recovery.ts
acb7936f00fc239914fc5812072ecf093e977021 src/memory/source-fingerprint.ts

ShenSeanChen/waku-agent @ 53358d9ada438ca1239024f695b0dadf74fd377b
2267abebfb0592c82c49c72e4db42962c3c5645b waku/db.py
a54651e48fcc583e41e640b9893821bbf4e35e15 waku/memory/consolidation.py
41adb3b7b4e773bcfdb738b78e5f4a3a91096b8c waku/memory/episodic/store.py
12f12bfee7a24b75dcd6f43bbd6ecb14c14a3cd1 waku/memory/semantic/mem0_store.py
41f0a3767ca37ca285018c3354081f1cadf97914 waku/memory/semantic/store.py

dafeiyu-dsh/deploy/dafeiyu-dsh/dsh-hdsi @ 6d651a7caaf7037b6b1c5ab01d788998d670621a
ada1a8176b23b97e70d89300c3f06c3c471bec2c LICENSE
0624b98fe6829ed26f9d27078bf4ff62db0bef53 UPSTREAM.json
221e7da1908a93a8a4b515c66c4138527c1756f0 lib/persona.js
40f470acb783fb7ee722671826ba7a8aaa7070b5 lib/recall.js
539f4b7995f21979411fa8f9dc1cf5f105296d53 lib/write.js
9d4a01248c3b3b3c3dacc93f64471f9f4bfe8113 test/memory-tool.test.mjs
0d27f3c4e2b19aee6b60c5eb5a040e8a91c368aa vendor/knowledge-evidence.js
df6ea6388b5511d5f79564932c6c633781183c81 vendor/script-entry.js

NevaMind-AI/memU @ cfad6affcf2185f0cb386caf2866ddcda3f68fe6
ac3a349834ecb4ee847498be7395b6eca2acd4f9 src/memu/agentic_backend.py
e515769521b090724dd4fe6f569fbf6e26ac2c04 src/memu/app/memorize/lifecycle.py
4bb8f63f7e379770ee7585e6212f2b9627884326 src/memu/app/memorize/materialize.py
2c0c1fe16e7fa654b8fa4182587200529cb832fd src/memu/database/sqlite/models.py
aba3706cd8be8338c6ace67a47c33079760b17b9 src/memu/database/sqlite/repositories/recall_file_repo.py
003057a3333ab8759497d973b64033affe6fffb0 src/memu/database/sqlite/repositories/recall_file_segment_repo.py
5ad2d0da37694607ab1e408c3e862c17e778da08 src/memu/database/sqlite/repositories/resource_repo.py
8d50a8a0ba37d78c092e59fe7cb2bf539299d31a src/memu/hosts/bridging/manifest.py
1ed4ff81bcff0cf057ecae098c9dff9a8544906e src/memu/hosts/pi/retrieval-extension.ts

letta-ai/letta @ 8816d3a8516893bfdc0fa14bfb1235226012e295
f75c3422907f55d71685ae59afdc28498cde5a40 LICENSE
9a23cb4226d462b555ae75052e32370a7d82adee README.md

mem0ai/mem0 @ 01e71093f862b7a76d83384433f7be3a955da06e
d20d5102c3cf97ecbee54afd65893de4a11d26fe LICENSE
4885022277fb37adda6197e815ebda94ebfc37bc mem0-ts/package.json
98f39702f5e9b3087d32514c19cc866b358b7fa0 mem0-ts/src/oss/src/memory/index.ts
d3e4815f980a42effb3e1ad200b2cce95041d576 mem0-ts/src/oss/src/storage/SQLiteManager.ts
59324401d4541cb8ca72addd37c44674593daab3 mem0-ts/src/oss/src/storage/index.ts
0be4869cbfa2bae2b8cb0344c26bedcd174bca41 mem0-ts/src/oss/src/utils/telemetry.ts
```

## 复现实验

将下方 js 块另存为临时目录中的 probe.mjs。第一个参数为已存在的 M0 参考目录，包含 scallopbot 和 waku-agent 两个子目录。第二个参数为临时目录，仅需按上表对象 ID 放入 Letta 的 memory-format.ts、PersonalClaw 的 vector_memory.py 和 Mem0 的 SQLiteManager.ts，最后一份本地文件改名为 mem0-storage-SQLiteManager.ts。运行前用 git hash-object 与上表核对。无需复制 HDSI。

```sh
env -i "$(command -v node)" probe.mjs "$M0_ROOT" "$TEMP_DIR"
```

```js
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [root, dir] = process.argv.slice(2);
const sc = resolve(root, "scallopbot/src/memory");
const external = (name) => resolve(dir, name);
const source = (file, first, last) =>
  readFileSync(file, "utf8")
    .split("\n")
    .slice(first - 1, last)
    .join("\n");
const literals = (file, first, last) =>
  [...source(file, first, last).matchAll(/"([^"]+)"/g)].map((x) => x[1]).join("");
const out = (name, data) => console.log(name, JSON.stringify(data));
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
const hooks = registerHooks({
  resolve(s, c, next) {
    if (s === "./embeddings.js" && c.parentURL === pathToFileURL(sc + "/fact-dedupe.ts").href)
      return { url: pathToFileURL(sc + "/embeddings.ts").href, shortCircuit: true };
    return next(s, c);
  },
});
const { tokenJaccard, isNearDuplicateFact } = await import(sc + "/fact-dedupe.ts");
const { sourceMemoryFingerprint } = await import(sc + "/source-fingerprint.ts");
hooks.deregister();
for (const [a, b, vector] of [
  ["我爱滑冰", "我爱滑冰。"],
  ["我爱滑冰", "我喜欢滑冰"],
  ["我偏爱马铃薯", "我偏爱土豆"],
  ["我喜欢滑冰", "我不喜欢滑冰", true],
]) {
  const embedding = vector ? [1, 0] : undefined;
  out("Scallop.duplicates", {
    a,
    b,
    syntheticEqualVectors: !!vector,
    jaccard: tokenJaccard(a, b),
    duplicate: isNearDuplicateFact(
      { content: a, embedding },
      { content: b, matchType: "keyword", embedding },
      { embeddingThreshold: 0.95 },
    ),
  });
}
out("Scallop.fingerprint", {
  a: sourceMemoryFingerprint(["b", "a", "a"]),
  b: sourceMemoryFingerprint(["a", "b"]),
});
const schema = (i, j) => source(sc + "/db.ts", i, j);
db.exec(schema(1002, 1035) + schema(1078, 1087));
for (const id of ["old", "new", "summary"])
  db.prepare(
    "INSERT INTO memories(id,user_id,content,category,document_date,created_at,updated_at) VALUES(?,'u',?,'test',1,1,1)",
  ).run(id, id);
const edge = db.prepare(schema(4936, 4937));
edge.run("e1", "new", "old", "UPDATES", 1, 1);
edge.run("e2", "summary", "old", "DERIVES", 1, 1);
const current = () =>
  db
    .prepare("select id from memories where is_latest=1 order by id")
    .all()
    .map((x) => x.id);
out("Scallop.UPDATES", current());
db.prepare("delete from memories where id=?").run("old");
out("Scallop.afterSourceDelete", {
  current: current(),
  links: db.prepare("select count(*) n from memory_relations").get().n,
});
const { isCoreMemoryPath, isProjectedMemoryPath } = await import(external("memory-format.ts"));
out("Letta.v2", {
  core: isCoreMemoryPath("MEMORY.md", "memfs-v2"),
  child: isProjectedMemoryPath("a/x.md", new Set(["a/MEMORY.md"]), "memfs-v2"),
  noIndex: isProjectedMemoryPath("a/x.md", new Set(), "memfs-v2"),
});
const waku = resolve(root, "waku-agent/waku/db.py");
db.exec(source(waku, 26, 49));
db.exec(
  "insert into facts(subject,content) values('u','violet');update facts set content='olive';",
);
const hits = (v) => db.prepare("select count(*) n from facts_fts where facts_fts match ?").get(v).n;
out("Waku.afterUpdate", [hits("violet"), hits("olive")]);
db.exec("delete from facts");
out("Waku.afterDelete", hits("olive"));
const pc = external("vector_memory.py");
const table = source(pc, 447, 455);
db.exec(table);
for (const col of [
  "tier TEXT",
  "contributor TEXT",
  "holder TEXT",
  "weight REAL",
  "source_session TEXT",
  "superseded_by TEXT",
  "invalidated_at TEXT",
  "embedding BLOB",
])
  db.exec("ALTER TABLE semantic_memory ADD COLUMN " + col);
const upsert = db.prepare(literals(pc, 2248, 2251));
const put = (k, v) =>
  upsert.run(
    k,
    v,
    1,
    "test",
    "t",
    "t",
    "a",
    "user",
    1,
    "s",
    v,
    1,
    "test",
    "t",
    "user",
    1,
    "shared",
  );
const state = () =>
  db.prepare("select key,is_deleted,superseded_by from semantic_memory order by key").all();
put("A", "a");
put("B", "b");
db.exec(
  "ATTACH ':memory:' AS src;create table src.semantic_memory as select * from main.semantic_memory",
);
db.prepare(literals(pc, 2305, 2306)).run("B", "t", "t", "A");
out("PersonalClaw.retire", state());
const cols = "key,value_json,confidence,source,created_at,updated_at,embedding";
const merge = () =>
  db.exec(
    "insert or ignore into main.semantic_memory (" +
      cols +
      ") select " +
      cols +
      " from src.semantic_memory where is_deleted=0",
  );
merge();
out("PersonalClaw.mergeWithLocalMarker", state());
put("A", "a");
out("PersonalClaw.lowLevelUpsert", state());
db.exec("delete from main.semantic_memory");
merge();
out("PersonalClaw.mergeIntoEmpty", state());
const mm = external("mem0-storage-SQLiteManager.ts");
db.exec(source(mm, 19, 28));
db.prepare(source(mm, 41, 43).replaceAll("`", "").trim().replace(/,$/, "")).run(
  "M",
  "synthetic",
  null,
  "DELETE",
  "t",
  "t",
  1,
);
out(
  "Mem0.history",
  db.prepare("select action,previous_value,is_deleted from memory_history").all(),
);
out("SQLite.foreignKeys", db.prepare("pragma foreign_key_check").all());
db.close();
```
