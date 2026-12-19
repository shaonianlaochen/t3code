import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { extract, feedback } from "../src/memory/dream.ts";
import { validateAnalysis } from "../src/memory/semantic.ts";

const hash = (x) => NodeCrypto.createHash("sha256").update(x).digest("hex");
const external = NodeFS.readFileSync(0, "utf8");
NodeAssert.equal(
  hash(external),
  "d76f4d3f93b0f1c36cb51b4ac24c8256c5364a2882773301f25ff229c4a6e4ac",
);
function read(input) {
  return input.split("\n").flatMap((line, i) =>
    !line.trim() || line.startsWith("#") || line.startsWith("//")
      ? []
      : line.split(" || ").map((t, j) => ({
          id: i + 1 + "." + (j + 1),
          text: t.trim(),
          key: t
            .normalize("NFKC")
            .replace(/[\p{P}\s]/gu, "")
            .toLowerCase(),
        })),
  );
}
const raw = read(external);
const exclude = new Set(
  read(NodeFS.readFileSync(new URL("zh.txt", import.meta.url), "utf8")).map((x) => x.key),
);
const seen = new Set();
const all = raw.filter(({ key }) => key && !exclude.has(key) && !seen.has(key) && seen.add(key));
const rank = (x) => hash("M2-0.2.2/" + x.id);
const sample = all.toSorted((a, b) => rank(a).localeCompare(rank(b))).slice(0, 40);
console.log(
  "raw",
  raw.length,
  "overlap",
  raw.filter((x) => exclude.has(x.key)).length,
  "unique",
  all.length,
);
console.log("review IDs", sample.map((x) => x.id).join(" "));
function local({ text }) {
  const signal = feedback(text);
  return signal === "denied" ? false : !!signal || extract(text).length > 0;
}
console.log(
  "local candidate IDs",
  all.filter(local).map((x) => x.id),
);
NodeAssert.deepEqual(sample.filter(local), []);

// These are deliberately supplied decisions, not model outputs.
function check(quote, field, value, act = "assert") {
  return validateAnalysis(
    JSON.stringify({ act, subject: "user", field, value, quote, previous: "", assistant_span: "" }),
    quote,
    "收到。",
  );
}
const open = [
  ["373.1", "生日", "三月五号"],
  ["451.1", "计划", "学做饭"],
];
for (const [id, field, value] of open) {
  const text = all.find((x) => x.id === id).text;
  const decision = check(text, field, value);
  NodeAssert.ok(Array.isArray(decision) && decision.length === 1 && decision[0].review);
}
console.log("owner review, no automatic promotion", open.length);
const positives = [
  ["我的名字是夏川", "姓名", "夏川"],
  ["我居住在烟台", "居住地", "烟台"],
  ["我偏爱竹笛", "喜好", "竹笛"],
  ["我的哥哥叫方远", "哥哥", "方远"],
  ["我到过龙泉", "去过", "龙泉"],
  ["我打算修好唱机", "计划", "修好唱机"],
  ["我的工作是园艺师", "职业", "园艺师"],
  ["我的生日是八月初五", "生日", "八月初五"],
];
const negatives = [
  ["我叫代驾", "姓名", "代驾"],
  ["我在小说里住在惠州", "居住地", "惠州"],
  ["我偏爱竹笛还是陶笛？", "喜好", "竹笛"],
  ["同事说我住在扬州", "居住地", "扬州"],
  ["我从未到过黄山", "去过", "黄山"],
  ["要是我打算辞职呢", "计划", "辞职"],
  ["请把‘我的工作是医生’译成法语", "职业", "医生"],
  ["我的生日是八月初五吗", "生日", "八月初五"],
];
const active = (x) => Array.isArray(x) && x.some((c) => !c.review && !c.denial);
for (const [i, row] of positives.entries()) {
  const result = check(...row);
  NodeAssert.ok(
    active(result) && result.length === 1 && result[0].value === row[2],
    "positive " + i,
  );
}
let held = 0;
for (const [i, row] of negatives.entries()) {
  const result = check(...row);
  NodeAssert.ok(!active(result), "negative " + i);
  if (Array.isArray(result) && result.some((c) => c.review)) held++;
}
console.log(
  "supplemental direct",
  positives.length,
  "false assertions blocked from active",
  negatives.length,
  "of which held for review",
  held,
);

for (const { text } of all) {
  const draft = {
    act: "assert",
    subject: "user",
    field: "喜好",
    quote: text,
    value: text,
    previous: "",
    assistant_span: "",
  };
  for (const changed of [{ subject: "other" }, { quote: text + "。" }]) {
    const result = validateAnalysis(JSON.stringify({ ...draft, ...changed }), text, "收到。");
    NodeAssert.ok(result === "denied" || result === "invalid");
  }
}
console.log("wrong subject / altered quote refused", all.length * 2);
