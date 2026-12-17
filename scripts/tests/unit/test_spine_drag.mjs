// spine 拖拽配置烘焙：合成 ship_drag_datas 表对象驱动（零真实资产），
// 语义对齐游戏 SpinePaintingConst.ship_drag_datas（.agent/spine-interaction.md）。
// 数据源为设备直解的 spinepaintingconst 模块返回表：type 落模块常量原值数字
//（drag_type_normal=1 / drag_type_list=3），烘焙期解出 "normal"/"list"。
import test from "node:test";
import assert from "node:assert/strict";
import { bakeSpineDragData } from "../../../scripts/extract/spine/drag.js";

const DRAG_TABLE = {
  I404_2: {
    multiple_face: {},
    hit_area: ["drag"],
    drag_data: {
      type: 1,
      config_client: [
        {
          change_idle: "ex",
          click: false,
          action: "drag",
          idle: "normal",
          is_default: true,
        },
      ],
    },
  },
  zhuzi_2_DOA: {
    multiple_face: {},
    hit_area: ["drag"],
    drag_data: { type: 3, config_client: ["click1", "click2"] },
  },
  gated: {
    multiple_face: {},
    hit_area: ["drag", "skin_1", "skin_2"],
    drag_data: {
      type: 1,
      config_client: [
        { hit: "drag", idle: "normal", action: "a", active: true },
        { hit: "skin_1", skin: "1", click: true, skin_change: "2" },
        { hit: "skin_2", skin: "2", click: true, skin_change: "1" },
      ],
    },
  },
};

test("查表大小写不敏感：游戏权威 painting 串带原大小写，bundle 目录名全小写", () => {
  const baked = bakeSpineDragData(DRAG_TABLE, "i404_2");
  assert.ok(baked, "小写目录名应命中大写键 I404_2");
  assert.equal(baked.type, "normal");
  assert.equal(baked.config.length, 1);
  assert.equal(bakeSpineDragData(DRAG_TABLE, "zhuzi_2_doa").type, "list");
  // 原样键不受影响
  assert.ok(bakeSpineDragData(DRAG_TABLE, "I404_2"));
});

test("查表不命中（含大小写均不匹配）返回 null 走全旁路", () => {
  assert.equal(bakeSpineDragData(DRAG_TABLE, "nonexistent_1"), null);
  assert.equal(bakeSpineDragData(DRAG_TABLE, "i404_3"), null);
  assert.equal(bakeSpineDragData(null, "i404_2"), null);
  assert.equal(bakeSpineDragData(DRAG_TABLE, ""), null);
});

test("active 只在源条目显式给出时透传，缺省不补 true", () => {
  const baked = bakeSpineDragData(DRAG_TABLE, "gated");
  assert.equal(baked.config[0].active, true);
  assert.equal("active" in baked.config[1], false);
  assert.equal("active" in baked.config[2], false);
});

test("list 型 config_client 保留纯动作名数组", () => {
  const baked = bakeSpineDragData(DRAG_TABLE, "zhuzi_2_doa");
  assert.deepEqual(baked.config, ["click1", "click2"]);
});

test("multiple_face 非空时落产物（数字动作偏移表），空表不落", () => {
  const withMfTable = {
    I404_2: {
      multiple_face: { name: ["I404_2"], data: [["normal", 0], ["ex", 5]] },
      hit_area: ["drag"],
      drag_data: { type: 1, config_client: [DRAG_TABLE.I404_2.drag_data.config_client[0]] },
    },
  };
  const withMf = bakeSpineDragData(withMfTable, "I404_2");
  assert.deepEqual(withMf.multipleFace, {
    names: ["I404_2"],
    data: [["normal", 0], ["ex", 5]],
  });
  const withoutMf = bakeSpineDragData(DRAG_TABLE, "I404_2");
  assert.equal(withoutMf.multipleFace, undefined);
});
