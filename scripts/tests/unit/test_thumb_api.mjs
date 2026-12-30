// /api/thumb 缩略图链纯逻辑单测：dock 卡候选序、候选决断（缓存优先/索引兜底/全落空）、
// 并发闸上限。全部合成数据，不依赖设备与磁盘。
import { suite } from "../helpers/suite.mjs";
import {
  parseApkIconListing,
  pickThumbCandidate,
  shipyardCandidates,
  withThumbSlot,
} from "../../dev/api.js";

const { check, eq, section, finish } = suite("thumb api");

section("shipyardCandidates");
eq(
  "单候选：基底 painting 直出",
  shipyardCandidates({ altPaintings: [] }, "anninvwang_3"),
  ["anninvwang_3"],
);
eq(
  "双形态条目：基底 -> alt 侧",
  shipyardCandidates({ altPaintings: ["wuerlixi_alt"] }, "wuerlixi"),
  ["wuerlixi", "wuerlixi_alt"],
);
eq(
  "_asmr 后缀剥离候选殿后",
  shipyardCandidates({}, "duwei_2_asmr"),
  ["duwei_2_asmr", "duwei_2"],
);
eq(
  "alt 侧与基底同名时去重",
  shipyardCandidates({ altPaintings: ["changshehao_2"] }, "changshehao_2"),
  ["changshehao_2"],
);
eq("目录条目缺 altPaintings 字段", shipyardCandidates({}, "changshehao"), [
  "changshehao",
]);

section("pickThumbCandidate");
// sizeOf = 索引在册（值非 null）；cachedOf = 磁盘缓存命中
const sizeOf = (n) => ({ a: 100, b: 200 }[n] ?? null);
eq(
  "无缓存：取索引在册的第一个候选",
  pickThumbCandidate(["a", "b"], () => false, sizeOf),
  "a",
);
eq(
  "缓存命中优先于索引序（a 在册未缓存、b 缓存命中）",
  pickThumbCandidate(["a", "b"], (n) => n === "b", sizeOf),
  "b",
);
eq(
  "首候选索引查不到时落到次候选",
  pickThumbCandidate(["x", "b"], () => false, sizeOf),
  "b",
);
eq(
  "全部落空返回 null",
  pickThumbCandidate(["x", "y"], () => false, () => null),
  null,
);
eq("空候选返回 null", pickThumbCandidate([], () => false, () => null), null);

section("parseApkIconListing");
const LISTING = [
  "Archive:  /data/app/~~abc==/base.apk",
  "  30441  1981-01-01 01:01   assets/AssetBundles/shipyardicon/banerwei.ys\r",
  "  30312  1981-01-01 01:01   assets/AssetBundles/shipyardicon/banerwei_3_hx.ys\r",
  "  31407  1981-01-01 01:01   assets/AssetBundles/shipyardicon/anninvwang_2.ys\r",
  "  31848  1981-01-01 01:01   assets/AssetBundles/shipyardicon/anninvwang_3.ys\r",
  "  25088  1981-01-01 01:01   assets/AssetBundles/shipyardicon/bangkeshan.ys\r",
  "---------                     -------",
  " 79848168                     2670 files",
].join("\n");
eq(
  "提 .ys 条目名，剔 _hx 与非条目行",
  [...parseApkIconListing(LISTING)].sort(),
  ["anninvwang_2", "anninvwang_3", "banerwei", "bangkeshan"],
);
eq("空输入", [...parseApkIconListing("")], []);

section("withThumbSlot 并发闸");
let peak = 0;
let running = 0;
const run = () =>
  withThumbSlot(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
  });
await Promise.all([run(), run(), run(), run()]);
check("4 个并发任务峰值并发 ≤ 2", peak <= 2, `峰值 ${peak}`);
check("全部任务完成", running === 0);

finish();
