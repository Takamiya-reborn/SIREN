// 嵌套 clip 剔除纯函数：合成骨架驱动（零真实资产），语义对齐官方 spine 运行时的
// SkeletonClipping.clipStart（clip 激活期内再起的 clip 被忽略）。背景见 src/spine/mount/nestedClips.js。
import test from "node:test";
import assert from "node:assert/strict";
import { pruneNestedClips } from "../../../src/spine/mount/nestedClips.js";

const CLIP = 6; // pixi-spine/base AttachmentType.Clipping
const MESH = 1;

/** 构造骨架：slots 名单 + 单 default 皮肤，attachments 按槽名给 {type,endSlot?} */
function build(slotNames, entries) {
  const slots = slotNames.map((name, index) => ({ name, index }));
  const byName = new Map(slotNames.map((name, i) => [name, i]));
  const skin = {
    name: "default",
    attachments: slotNames.map((_, i) => {
      const atts = entries[i];
      if (!atts) return undefined;
      return Object.fromEntries(
        atts.map((a) => [
          a.name,
          {
            type: a.type,
            endSlot: a.end != null ? { index: byName.get(a.end) } : undefined,
          },
        ]),
      );
    }),
  };
  return { slots, skins: [skin] };
}

test("顺序不重叠的 clip 全保留", () => {
  const data = build(
    ["clipA", "body1", "endA", "clipB", "body2", "endB"],
    [
      [{ name: "cA", type: CLIP, end: "endA" }],
      [{ name: "m1", type: MESH }],
      undefined,
      [{ name: "cB", type: CLIP, end: "endB" }],
      [{ name: "m2", type: MESH }],
      undefined,
    ],
  );
  const pruned = pruneNestedClips(data, CLIP);
  assert.equal(pruned.length, 0);
  assert.ok(data.skins[0].attachments[0].cA);
  assert.ok(data.skins[0].attachments[3].cB);
});

test("激活期内再起的 clip 被剔除（嵌套）", () => {
  const data = build(
    ["clipA", "clipB", "eye", "endB", "endA"],
    [
      [{ name: "cA", type: CLIP, end: "endA" }],
      [{ name: "cB", type: CLIP, end: "endB" }],
      [{ name: "eyeMesh", type: MESH }],
      undefined,
      undefined,
    ],
  );
  const pruned = pruneNestedClips(data, CLIP);
  assert.deepEqual(pruned, [{ skin: "default", slot: 1, name: "cB" }]);
  assert.ok(data.skins[0].attachments[0].cA);
  assert.equal(data.skins[0].attachments[1].cB, undefined);
});

test("结束槽到达后后续 clip 重新生效", () => {
  const data = build(
    ["clipA", "endA", "clipB", "body"],
    [
      [{ name: "cA", type: CLIP, end: "endA" }],
      undefined,
      [{ name: "cB", type: CLIP, end: null }],
      [{ name: "m", type: MESH }],
    ],
  );
  const pruned = pruneNestedClips(data, CLIP);
  assert.equal(pruned.length, 0);
  assert.ok(data.skins[0].attachments[2].cB);
});

test("无结束槽的 clip 覆盖到骨架末尾，其后 clip 全剔除", () => {
  const data = build(
    ["clipA", "clipB", "body"],
    [
      [{ name: "cA", type: CLIP, end: null }],
      [{ name: "cB", type: CLIP, end: "body" }],
      [{ name: "m", type: MESH }],
    ],
  );
  const pruned = pruneNestedClips(data, CLIP);
  assert.deepEqual(pruned, [{ skin: "default", slot: 1, name: "cB" }]);
});

test("非 clip 类型不参与判定", () => {
  const data = build(
    ["clipA", "mesh", "endA"],
    [
      [{ name: "cA", type: CLIP, end: "endA" }],
      [{ name: "m", type: MESH }],
      undefined,
    ],
  );
  const pruned = pruneNestedClips(data, CLIP);
  assert.equal(pruned.length, 0);
  assert.ok(data.skins[0].attachments[1].m);
});
