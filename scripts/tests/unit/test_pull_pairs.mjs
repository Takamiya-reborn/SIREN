// pull_bundles 双形态配对展开：合成 catalog 驱动，语义 = 点名任一侧整组拉取（形态开关需两侧产物）。
import test from "node:test";
import assert from "node:assert/strict";
import { expandDualFormIds } from "../../pull_bundles.js";

const CATALOG = {
  entries: [
    { painting: "yunlong_2", ani: true, altPaintings: ["yunlong_3"] },
    { painting: "jianwu_2", l2d: true, ani: true, altPaintings: ["jianwu_3"] },
    { painting: "mosike_2", ani: true },
    { painting: "wuzang_3", l2d: true },
  ],
};

test("点名 altPaintings 侧整组展开，基底在前", () => {
  const { ids, paired } = expandDualFormIds(["yunlong_3"], CATALOG);
  assert.deepEqual(ids, ["yunlong_2", "yunlong_3"]);
  assert.deepEqual(paired, ["yunlong_2 ↔ yunlong_3"]);
});

test("点名基底侧同样整组展开", () => {
  const { ids } = expandDualFormIds(["jianwu_2"], CATALOG);
  assert.deepEqual(ids, ["jianwu_2", "jianwu_3"]);
});

test("大小写不敏感（游戏权威 painting 串可带大写）", () => {
  const { ids } = expandDualFormIds(["YunLong_3"], CATALOG);
  assert.deepEqual(ids, ["yunlong_2", "yunlong_3"]);
});

test("非配对皮肤与不在 catalog 的名字原样保留", () => {
  const { ids, paired } = expandDualFormIds(
    ["mosike_2", "wuzang_3", "changeskin/black"],
    CATALOG,
  );
  assert.deepEqual(ids, ["mosike_2", "wuzang_3", "changeskin/black"]);
  assert.deepEqual(paired, []);
});

test("多个点名去重合并为单组", () => {
  const { ids } = expandDualFormIds(["yunlong_2", "yunlong_3"], CATALOG);
  assert.deepEqual(ids, ["yunlong_2", "yunlong_3"]);
});

test("catalog 缺失时原样保留（调用方已告警）", () => {
  const { ids, paired } = expandDualFormIds(["yunlong_2"], null);
  assert.deepEqual(ids, ["yunlong_2"]);
  assert.deepEqual(paired, []);
});
