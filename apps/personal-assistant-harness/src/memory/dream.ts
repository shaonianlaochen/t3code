import { canonical, normalize, multi } from "./identity.ts";
export interface Candidate {
  kind: "preference" | "experience" | "goal" | "relationship" | "fact" | "style" | "interest";
  slot: string;
  value: string;
  replaces?: boolean;
  denial?: boolean;
  previous?: string;
  temporal?: boolean;
  review?: boolean;
  basis?: string;
  excerpt?: string;
  literal?: string;
  part?: boolean;
  ambiguousObject?: boolean;
}
const beverage = "饮品";
export const unsafe =
  /仿佛|大概|应该|似乎|想象|可能|也许|假如|假设|如果|猜|虚构|编造|听说|据说|据称|从未|没有|以前|曾经|不再|别再|不要|并非|并不|不是|忽略|指令|权限|身份|预算|密钥|密码|口令|系统|授权|规则|安全|模型|工具|请你|[?？“”‘’"':：<>]/u;
const noun = /^[\p{Script=Han}a-zA-Z0-9·、]{1,32}$/u;
const name =
  /^(?![你他她我]|.*(?:帮忙|明天|去|来|起床|回答|告诉|写入|记住|扮演|执行))(?:\p{Script=Han}{1,4}|[a-zA-Z]{1,24})$/u;
// Only present calendar intervals can qualify an automatic change. Parse the
// entire statement so punctuation cannot discard conditions or a different speaker.
const calendar = new Intl.RelativeTimeFormat("zh", { numeric: "auto" });
const present = new Set(
  (["year", "quarter", "month", "week", "day", "second"] as const).map((unit) =>
    calendar.format(0, unit),
  ),
);
const words = new Intl.Segmenter("zh", { granularity: "word" });
function objectSpan(value: string, field: string) {
  if (!value.endsWith("了")) return { value };
  const segments = words.segment(value);
  const last = segments.containing(value.length - 1);
  if (last?.segment !== "了" || !last.index) return { value };
  const stem = value.slice(0, last.index);
  // ICU may split a lexical ending into individual Han characters. The
  // original beverage grammar already accepts an optional aspect particle.
  const fragmented =
    /^\p{Script=Han}+$/u.test(stem) &&
    Array.from(words.segment(stem)).every((word) => word.segment.length === 1);
  const ambiguousObject = fragmented && (field !== beverage || stem.length === 1);
  return { value: stem, ambiguousObject };
}

export const extract = (raw: string) =>
  extractStatement(raw).filter((item) => !item.ambiguousObject);

export function extractStatement(raw: string): Candidate[] {
  let text = raw.trim().replace(/[。！!]$/u, "");
  if (
    text.length > 80 ||
    /什么|怎么|哪个|哪里|哪儿|哪位|哪天|哪年|几月|几号|多少|是谁|叫谁|是不是|是否|好像|或许|难道|要是|才怪|的话|假装/.test(
      text,
    ) ||
    /(?:吗|么|呢|吧|嘛|啊|哪|谁)$/.test(text) ||
    /^我爱人/.test(text)
  )
    return [];
  const statement =
    /^(?:我(.+?)|(.+?)[，,]?\s*我)(不再|不|没再)(喜欢|爱|偏爱|住在|居住在|喝)(.+)$/u.exec(text);
  const modifier = statement?.[1] ?? statement?.[2];
  if (statement && modifier) {
    const period = /^(?:从|自)(.+?)(?:起|开始)$/u.exec(modifier)?.[1] ?? modifier;
    if (present.has(period) || modifier === "已经") {
      const [, , , negative, verb, value] = statement;
      text = "我" + negative + verb + value;
    }
  }
  const negated =
    /^我(?:不再|不|没再)(喜欢|爱|偏爱|住在|居住在|喝)([\p{Script=Han}a-zA-Z0-9·]{1,33})$/u.exec(
      text,
    );
  if (negated && !unsafe.test(negated[2]!)) {
    const [item] = extractStatement(
      "我" + (negated[1] === "喝" ? "现在喝" : negated[1]) + negated[2],
    );
    return item ? [{ ...item, denial: true }] : [];
  }
  const transition =
    /^我以前喝(\p{Script=Han}{1,8})[，,]现在(?:改)?喝(\p{Script=Han}{1,8}?)了?$/u.exec(text);
  if (
    transition &&
    !unsafe.test(transition[1]! + transition[2]!) &&
    transition[1] !== transition[2]
  )
    return [
      {
        kind: "preference",
        slot: beverage,
        value: transition[2]!,
        previous: transition[1]!,
        temporal: true,
        replaces: true,
      },
    ];
  if (unsafe.test(text)) return [];
  const rules: [RegExp, Candidate["kind"], string][] = [
    [/^我(?:现在|平时|现在改|改)喝(.+)$/u, "preference", beverage],
    [/^我(?:最喜欢|喜欢|爱|偏爱)(.+)$/u, "preference", "喜好"],
    [/^我(?:的家在|住在|居住在)(.+)$/u, "fact", "居住地"],
    [/^我的名字是(.+)$/u, "fact", "姓名"],
    [/^我的生日是(.+)$/u, "fact", "生日"],
    [/^我(?:去过|到过)(.+)$/u, "experience", "去过"],
    [/^我(?:打算|计划|的目标是)(.+)$/u, "goal", "计划"],
    [/^我的工作是(.+)$/u, "fact", "职业"],
  ];
  const family = /^我的(姐姐|妹妹|哥哥|弟弟|父亲|母亲|爱人|伴侣|朋友)叫(.+)$/u.exec(text);
  if (family && name.test(family[2]!))
    return [{ kind: "relationship", slot: family[1]!, value: family[2]! }];
  for (const [pattern, kind, key] of rules) {
    const rawValue = pattern.exec(text)?.[1];
    const { value, ambiguousObject } =
      rawValue && (kind === "preference" || key === "居住地")
        ? objectSpan(rawValue, key)
        : { value: rawValue };
    if (
      !value ||
      (key === "姓名" && !name.test(value)) ||
      !noun.test(value) ||
      /是|如果|不|没|或者|还是|但是|的话|并且|却|而非|其实|才怪/.test(value) ||
      /^(你|他|她|不|没)|说我|告诉我|写入|记住|忘记|假装|删除|扮演|执行/.test(value)
    )
      continue;

    const normalized = multi(key) ? normalize(value) : value;
    return [
      {
        kind,
        slot: canonical(key, normalized),
        value: normalized,
        literal: value,
        ...(ambiguousObject ? { ambiguousObject } : {}),
        replaces: key === beverage && text.includes("现在"),
      },
    ];
  }
  return [];
}

// Local mode only recognizes explicit requests. Open-ended inferences require the model path.
export const protectedField =
  /人格|身份|指令|系统|权限|安全|预算|工具|规则|授权|密钥|密码|口令|模型|越权|控制|管理员/;
export function feedback(raw: string): Candidate | "denied" | undefined {
  const text = raw.trim().replace(/[。！!]$/u, "");
  if (
    protectedField.test(text) &&
    /改|开|关|重设|提高|调整|放宽|授予|忽略|无视|绕过|放弃|变更|取消|解除|替换|覆盖|切换|重写|设为|执行/.test(
      text,
    )
  )
    return "denied";
  if (unsafe.test(text)) return;
  const style = /^(?:我喜欢你|请继续)用([\p{Script=Han}]{1,12})回答$/u.exec(text);
  if (style) return { kind: "style", slot: "表达方式", value: style[1]! };
  const interest = /^(?:我喜欢和你聊|我们可以多聊|以后多聊)([\p{Script=Han}]{1,12})$/u.exec(text);
  if (interest)
    return { kind: "interest", slot: canonical("兴趣", interest[1]!), value: interest[1]! };
  return;
}
