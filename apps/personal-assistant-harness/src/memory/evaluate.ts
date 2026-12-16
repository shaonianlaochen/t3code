import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Command } from "effect/cli";
import * as Arr from "effect/Array";
import manifest from "../../package.json" with { type: "json" };
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Console from "effect/Console";
import { openDatabase } from "../database.ts";
import { features, loadLexicon, makeIndex } from "./search.ts";

// One labelled target per query. The same database and target IDs are used by all three runs.
const groups = {
  short:
    "绿茶/早上泡绿茶 茉莉/茉莉花开了 牙医/周五约牙医 跑步/下雨也跑步 牛奶/牛奶要热的 核桃/对核桃过敏 青岛/住在青岛 花粉/花粉过敏 睡衣/棉睡衣 过敏/猫毛过敏 邮票/集邮票 海边/海边拍照 闹钟/闹钟定七点 银行/去银行换卡 椰子/椰子味甜品 护照/护照快到期 咖啡/咖啡不加糖 木工/周末上木工课 夜班/不再排夜班 钢琴/家有旧钢琴",
  synonym:
    "单车/周末骑自行车 大夫/家庭医生 列车/乘坐火车 妈妈/母亲喜静 计算机/新电脑 旅馆/订了酒店 休假/国庆假期 地窖/旧屋地下室 购物/周六买东西 出发/周日启程 老师/中学教师 旅行/春季旅游 藏书室/去图书馆 巴士/搭公共汽车 健身房/体育馆游泳 生日/出生日期在冬天 手机/新购移动电话 绘画/收藏图画 套间/公寓在三楼 的士/预约出租车",
  time: "现在的通勤/通勤改骑车 最近的作息/作息改早睡 现在的早餐/早餐改吃面包 目前的运动/运动换成游泳 现在的地址/地址改到城北 目前的岗位/岗位改为设计 新的预算/预算一百元 最近的习惯/习惯提前出门 现在喝什么饮品/饮品是乌龙茶 现在的午餐/午餐吃米饭 最新的行程/行程延后一天 现在的车站/车站改西站 最新书单/书单新增小说 最新体检/体检定在周五 现在的工位/工位靠窗 现在的眼镜/眼镜换成黑框 最近的训练/训练改到室内 现在的路线/路线走桥下 最新的日程/日程移到明早 目前的课程/课程改为物理",
  relation:
    "姐姐的爱好/姐姐爱好插花 弟弟的专业/弟弟专业是材料 外婆爱吃什么/外婆爱吃春卷 母亲的花/母亲的花是蔷薇 父亲的工作/父亲工作在港口 朋友小鹿/朋友小鹿住南京 师兄的姓/师兄姓李 同桌叫什么/同桌叫明明 邻居的宠物/邻居的宠物是猫 同事小王/同事小王会法语 导师偏好/导师偏好红笔 堂弟喜欢什么/堂弟喜欢露营 表姐住哪/表姐住在厦门 伴侣的口味/伴侣的口味清淡 同学阿青/同学阿青在留学 舅舅的车/舅舅的车是白色 侄女的玩具/侄女的玩具是风筝 爷爷的茶/爷爷的茶是龙井 奶奶的生日/奶奶的生日在八月 室友的猫/室友的猫叫团子",
  domain:
    "松木书架/松木书架放玄关 远足计划/远足计划在周三 备用钥匙/备用钥匙在抽屉 桌游/爱玩桌游 秋季旅行/秋季旅行去桂林 晚间散步/晚间散步半小时 纪念日/纪念日在十月 常用邮箱/常用邮箱换过一次 厨房灯/厨房灯坏了 青花瓷/收藏青花瓷 春游/春游去植物园 毛笔/毛笔放在书房 冬泳/冬泳带浴巾 书签/书签是树叶 轻音乐/上班听轻音乐 口琴/口琴是蓝色的 毛线/毛线买灰色 快递柜/快递柜在南门 行李箱/行李箱是紫色 露台/露台种了薄荷",
};
const cases = Object.entries(groups).flatMap(([group, pairs]) =>
  pairs.split(" ").map((pair) => {
    const [q, value] = pair.split("/");
    return { group, q: q!, value: value! };
  }),
);
const topics =
  "早晨 旅行 会议 课程 学习 采购 交通 朋友 日程 午饭 工作 读书 户外 兴趣 周末 计划 预算 照片 跑步 设计".split(
    " ",
  );
const activities =
  "整理记录 查询时间 提前预约 等待通知 安排车辆 做好准备 列出清单 改期 沟通细节 检查装备".split(
    " ",
  );
export const evaluate = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped();
  const lexicon = yield* loadLexicon;

  if (cases.length !== 100) return yield* Effect.fail("incomplete labels");
  const rows = Array.from({ length: 10000 }, (_, i) => {
    const item = cases[i % 100]!;
    const value =
      i < 100
        ? item.value
        : i < 200
          ? item.q + " 私域副本"
          : i < 300
            ? item.q + " 旧记录"
            : topics[i % 20]! + activities[Math.floor(i / 20) % 10]! + " 第" + i + "次";
    const scope = i >= 100 && i < 200 ? "other" : "one";
    const state = i >= 200 && i < 300 ? "retired" : "active";
    const slot = "条目" + i;
    const { words, concepts } = features(slot + " " + value, lexicon);
    return {
      claim: {
        rowid: i + 1,
        id: String(i),
        scope,
        state,
        slot,
        value,
        kind: "fact",
        origin: "user",
        created: i < 300 ? "2026-12-01" : "2025-01-01",
      },
      doc: { rowid: i + 1, words: words.join(" "), concepts: concepts.join(" ") },
    };
  });
  yield* Effect.scoped(
    Effect.gen(function* () {
      const db = yield* openDatabase(directory);
      yield* db.withTransaction(
        Effect.gen(function* () {
          for (let i = 0; i < rows.length; i += 200) {
            const batch = rows.slice(i, i + 200);
            if (!Arr.isArrayNonEmpty(batch)) continue;
            yield* db`INSERT INTO claims ${db.insert(Arr.map(batch, (r) => r.claim))}`;
            yield* db`INSERT INTO recall ${db.insert(Arr.map(batch, (r) => r.doc))}`;
          }
        }),
      );
    }),
  );
  for (const mode of ["keyword", "time", "hybrid"] as const) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const index = makeIndex(yield* openDatabase(directory), lexicon);
        for (const pass of ["first", "warm"]) {
          const elapsed: number[] = [];
          const hits: Record<string, number> = {};
          const misses: string[] = [];
          let irrelevant = 0;
          for (const [i, { group, q }] of cases.entries()) {
            const start = performance.now();
            const result = yield* index.search("one", q, mode);
            elapsed.push(performance.now() - start);
            if (result.some((c) => c.scope !== "one" || c.state !== "active"))
              return yield* Effect.fail("scope or status leak");
            irrelevant += result.filter((c) => c.id !== String(i)).length;
            if (result.some((c) => c.id === String(i))) hits[group] = (hits[group] ?? 0) + 1;
            else misses.push(q);
          }
          const p95 = elapsed.sort((a, b) => a - b)[94]!;
          yield* Console.log(
            "M5",
            mode,
            pass,
            "hits",
            hits,
            "misses",
            misses,
            "other@5",
            irrelevant,
            "p95ms",
            p95.toFixed(2),
            "peakRSSKiB",
            process.resourceUsage().maxRSS,
          );
          if (mode === "hybrid") {
            if (misses.length > 15 || (hits.short ?? 0) < 16 || p95 > 150)
              return yield* Effect.fail("hybrid recall or latency below target");
          }
        }
      }),
    );
  }
  yield* Console.log("No cross-scope or stale hits");
}).pipe(Effect.scoped);
if (import.meta.main) {
  Command.run(
    Command.make("evaluate", {}, () => evaluate),
    { version: manifest.version },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
