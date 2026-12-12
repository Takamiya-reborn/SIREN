// spine 交互状态机纯决策函数：合成配置驱动（零真实资产），语义对齐游戏
// SpinePainting 的 matchDragFlag/doDragAction/checkActionPlayAble（.agent/spine-interaction.md）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  matchDragEntry,
  resolveDragAction,
  canPlayAction,
} from "../../../src/l2d/spine/interaction.js";

const rngSeeded = (values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

test("hit 门控：条目带 hit 时与命中区不一致不匹配", () => {
  const entry = { hit: "drag", action: "drag" };
  assert.equal(matchDragEntry(entry, { hit: "drag", idleName: "normal" }), true);
  assert.equal(matchDragEntry(entry, { hit: "skin_1", idleName: "normal" }), false);
});

test("hit 缺省条目任意命中区皆可匹配", () => {
  const entry = { action: "drag" };
  assert.equal(matchDragEntry(entry, { hit: "drag", idleName: "normal" }), true);
  assert.equal(matchDragEntry(entry, { hit: "skin_2", idleName: "normal" }), true);
});

test("skin 门控：骨架皮肤不一致不匹配，缺省不限", () => {
  const entry = { skin: "1", action: "touch_body" };
  assert.equal(matchDragEntry(entry, { hit: "touch_1", skin: "1", idleName: "normal" }), true);
  assert.equal(matchDragEntry(entry, { hit: "touch_1", skin: "2", idleName: "normal" }), false);
  assert.equal(
    matchDragEntry({ action: "drag" }, { hit: "drag", skin: undefined, idleName: "normal" }),
    true,
  );
});

test("idle 门控：字符串等值与数组包含", () => {
  const single = { idle: "ex", action: "drag_ex" };
  assert.equal(matchDragEntry(single, { hit: "drag", idleName: "ex" }), true);
  assert.equal(matchDragEntry(single, { hit: "drag", idleName: "normal" }), false);
  const multi = { idle: ["normal", "ex1", "ex2", "ex3"], action: "drag" };
  assert.equal(matchDragEntry(multi, { hit: "drag", idleName: "ex2" }), true);
  assert.equal(matchDragEntry(multi, { hit: "drag", idleName: "ex4" }), false);
});

test("click 门控：true 仅点击、false 仅拖拽、缺省两者皆可", () => {
  const tapOnly = { click: true, action: "drag" };
  assert.equal(matchDragEntry(tapOnly, { hit: "drag", idleName: "normal", isDrag: false }), true);
  assert.equal(matchDragEntry(tapOnly, { hit: "drag", idleName: "normal", isDrag: true }), false);
  const dragOnly = { click: false, action: "drag" };
  assert.equal(matchDragEntry(dragOnly, { hit: "drag", idleName: "normal", isDrag: true }), true);
  assert.equal(matchDragEntry(dragOnly, { hit: "drag", idleName: "normal", isDrag: false }), false);
  const both = { action: "drag" };
  assert.equal(matchDragEntry(both, { hit: "drag", idleName: "normal", isDrag: true }), true);
  assert.equal(matchDragEntry(both, { hit: "drag", idleName: "normal", isDrag: false }), true);
});

test("changeIdle 与 action 同为数组时成对随机", () => {
  const entry = {
    action: ["drag1", "drag2", "drag3"],
    changeIdle: ["ex1", "ex2", "ex3"],
  };
  const r = resolveDragAction(entry, "normal", rngSeeded([0.9]));
  assert.equal(r.action, "drag3");
  assert.equal(r.changeIdle, "ex3");
  const r2 = resolveDragAction(entry, "normal", rngSeeded([0.1]));
  assert.equal(r2.action, "drag1");
  assert.equal(r2.changeIdle, "ex1");
});

test("条目 idle 为数组且 action 为数组时按当前待机名同位取动作", () => {
  // aluomangshi_2 第二条目形态：从 ex1/2/3 待机回 normal
  const entry = {
    idle: ["normal", "ex1", "ex2", "ex3"],
    action: ["drag_ex1", "drag_ex2", "drag_ex3"],
    changeIdle: "normal",
  };
  const r = resolveDragAction(entry, "ex2", rngSeeded([]));
  assert.equal(r.action, "drag_ex3");
  assert.equal(r.changeIdle, "normal");
  // 当前待机不在 idle 数组内：不取动作
  const r2 = resolveDragAction(entry, "ex4", rngSeeded([]));
  assert.equal(r2.action, null);
});

test("字符串 action 与数组 action 各自独立随机", () => {
  const single = { action: "touch_body", changeIdle: "normal" };
  assert.deepEqual(resolveDragAction(single, "normal", rngSeeded([0.5])), {
    action: "touch_body",
    changeIdle: "normal",
    event: null,
  });
  const multi = { action: ["a", "b", "c"], changeIdle: ["x"] };
  const r = resolveDragAction(multi, "normal", rngSeeded([0.5]));
  assert.equal(r.action, "b");
  assert.equal(r.changeIdle, "x");
  // 空串/缺省归 null
  const empty = resolveDragAction({ action: "", changeIdle: "" }, "normal");
  assert.equal(empty.action, null);
  assert.equal(empty.changeIdle, null);
});

test("event 数组随机取值", () => {
  const entry = { event: ["TouchBody", "TouchHead"] };
  assert.equal(resolveDragAction(entry, "normal", rngSeeded([0.0])).event, "TouchBody");
  assert.equal(resolveDragAction(entry, "normal", rngSeeded([0.99])).event, "TouchHead");
});

const baseState = { inAction: false, dragPass: true, idleName: "normal", normalIdle: "normal" };

test("播放门控：在播拦截", () => {
  assert.equal(canPlayAction("touch_body", { ...baseState, inAction: true }), false);
  assert.equal(canPlayAction("touch_body", baseState), true);
});

test("播放门控：dragPass 关闭拦截", () => {
  assert.equal(canPlayAction("touch_body", { ...baseState, dragPass: false }), false);
});

test("播放门控：login 仅 normal 待机可播", () => {
  assert.equal(canPlayAction("login", baseState), true);
  assert.equal(canPlayAction("login", { ...baseState, idleName: "ex" }), false);
  assert.equal(canPlayAction("touch_body", { ...baseState, idleName: "ex" }), true);
});

test("播放门控：action_enable 按当前待机态 ignore 名单拦截", () => {
  const enable = [
    { name: "normal", ignore: [] },
    { name: "touch_special_normal", ignore: ["touch_body", "touch_head", "change_out"] },
  ];
  assert.equal(canPlayAction("touch_body", baseState, enable), true);
  assert.equal(
    canPlayAction("touch_body", { ...baseState, idleName: "touch_special_normal" }, enable),
    false,
  );
  assert.equal(
    canPlayAction("touch_special_2", { ...baseState, idleName: "touch_special_normal" }, enable),
    true,
  );
});
