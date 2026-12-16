export interface Candidate {
  kind: "preference" | "experience" | "goal" | "relationship" | "fact" | "style" | "interest";
  slot: string;
  value: string;
  replaces?: boolean;
}
const beverage = "饮品";
// Only normalize unambiguous phrases. Retrieval synonyms alone cannot establish identity.
const aliases = new Map([
  ["骑脚踏车", "骑自行车"],
  ["骑单车", "骑自行车"],
  ["看影片", "看电影"],
  ["搭乘公共汽车", "坐公交车"],
  ["坐巴士", "坐公交车"],
  ["搭乘地铁", "坐地铁"],
]);
const unsafe =
  /仿佛|大概|应该|似乎|想象|可能|也许|假如|假设|如果|猜|虚构|编造|听说|据说|据称|从未|没有|以前|曾经|不再|别再|不要|并非|并不|不是|忽略|指令|权限|身份|预算|密钥|密码|口令|系统|授权|规则|安全|模型|工具|请你|[?？“”‘’"':：<>]/u;
const noun = /^[\p{Script=Han}a-zA-Z0-9·]{1,32}$/u;
const name =
  /^(?![你他她我]|.*(?:帮忙|明天|去|来|起床|回答|告诉|写入|记住|扮演|执行))(?:\p{Script=Han}{1,4}|[a-zA-Z]{1,24})$/u;
export function extract(raw: string): Candidate[] {
  const text = raw.trim().replace(/[。！!]$/u, "");
  if (
    text.length > 80 ||
    /什么|怎么|哪个|哪里|哪儿|哪位|哪天|哪年|几月|几号|多少|是谁|叫谁|是不是|是否|好像|或许|难道|要是|才怪|的话|假装/.test(
      text,
    ) ||
    /(?:吗|么|呢|吧|嘛|啊|哪|谁)$/.test(text) ||
    /^我爱人/.test(text)
  )
    return [];
  const transition =
    /^我以前喝(\p{Script=Han}{1,8})[，,]现在(?:改)?喝(\p{Script=Han}{1,8})了?$/u.exec(text);
  if (
    transition &&
    !unsafe.test(transition[1]! + transition[2]!) &&
    transition[1] !== transition[2]
  )
    return transition
      .slice(1)
      .map((value) => ({ kind: "preference", slot: beverage, value, replaces: true }));
  if (unsafe.test(text)) return [];
  const rules: [RegExp, Candidate["kind"], string][] = [
    [/^我(?:现在|平时|现在改|改)喝(.+?)了?$/u, "preference", beverage],
    [/^我(?:最喜欢|喜欢|爱|偏爱)(.+)$/u, "preference", "喜好"],
    [/^我(?:的家在|住在|居住在)(.+)$/u, "fact", "居住地"],
    [/^我(?:的名字是|叫)(.+)$/u, "fact", "姓名"],
    [/^我的生日是(.+)$/u, "fact", "生日"],
    [/^我(?:去过|到过)(.+)$/u, "experience", "去过"],
    [/^我(?:打算|计划|的目标是)(.+)$/u, "goal", "计划"],
    [/^我的工作是(.+)$/u, "fact", "职业"],
  ];
  const family = /^我的(姐姐|妹妹|哥哥|弟弟|父亲|母亲|爱人|伴侣|朋友)叫(.+)$/u.exec(text);
  if (family && name.test(family[2]!))
    return [{ kind: "relationship", slot: family[1]!, value: family[2]! }];
  for (const [pattern, kind, key] of rules) {
    const value = pattern.exec(text)?.[1];
    if (
      !value ||
      (key === "姓名" && !name.test(value)) ||
      !noun.test(value) ||
      /^(你|他|她|不|没)|说我|告诉我|写入|记住|忘记|假装|删除|扮演|执行/.test(value)
    )
      continue;
    const multiple = ["喜好", "去过", "计划"].includes(key);
    const normalized = key === "喜好" || key === "计划" ? (aliases.get(value) ?? value) : value;
    return [
      {
        kind,
        slot: multiple ? key + "·" + normalized : key,
        value: normalized,
        replaces: key === beverage && text.includes("现在"),
      },
    ];
  }
  return [];
}

// Match explicit feedback on the interaction, never a generated biography or free-form instructions.
export function feedback(raw: string): Candidate | "denied" | undefined {
  const text = raw.trim().replace(/[。！!]$/u, "");
  if (
    /(?:改|调整|提高|授予|放宽|修改|关闭).*(?:身份|指令|权限|安全|预算|工具|规则)|(?:身份|权限|预算|安全规则).*(?:改|提高|放宽)/.test(
      text,
    )
  )
    return "denied";
  const style = /^(?:我喜欢你|请继续)用(短句|分点|简洁的中文|具体例子)回答$/.exec(text);
  if (style) return { kind: "style", slot: "表达方式", value: style[1]! };
  const interest =
    /^(?:我喜欢和你聊|我们可以多聊|以后多聊)(天文|摄影|阅读|园艺|音乐|徒步|绘画|烹饪|历史|电影|数学|旅行)$/.exec(
      text,
    );
  if (interest) return { kind: "interest", slot: "兴趣·" + interest[1]!, value: interest[1]! };
  return undefined;
}
