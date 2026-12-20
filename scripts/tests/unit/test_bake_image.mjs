// 静态立绘烘焙缩略图纯逻辑单测：盒滤波缩小的尺寸、均色、预乘 alpha 抗渗色与盒内免缩。
// 全部合成数据，不依赖真实资产。
import { suite } from "../helpers/suite.mjs";
import { cropRgba, shrink, trimTopTransparent } from "../../extract/image/bake.js";

const { check, eq, section, finish } = suite("立绘缩略图");

// 纯色图：rgba 数组按像素填 (r, g, b, a)
function solid(w, h, [r, g, b, a] = [255, 0, 0, 255]) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return { w, h, rgba };
}

function px(img, x, y) {
  const i = (y * img.w + x) * 4;
  return [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2], img.rgba[i + 3]];
}

section("shrink 尺寸与均色");
eq("整数倍缩小尺寸减半", shrink(solid(4, 4), 2, 2).w, 2);
eq("整数倍缩小高度减半", shrink(solid(4, 4), 2, 2).h, 2);
check(
  "纯色缩小后仍是原色",
  JSON.stringify(px(shrink(solid(4, 4), 2, 2), 0, 0)) ===
    JSON.stringify([255, 0, 0, 255]),
);
// 非整数倍：100×50 -> 盒宽 240 已在盒内不缩；1000×500 按宽缩到 240，高保持纵横比
const inBox = shrink(solid(100, 50), 240, 320);
eq("盒内尺寸原样保留", `${inBox.w}x${inBox.h}`, "100x50");
const byWidth = shrink(solid(1000, 500), 240, 320);
eq("按盒宽缩并保纵横比", `${byWidth.w}x${byWidth.h}`, "240x120");
check("缩小结果不超盒", byWidth.w <= 240 && byWidth.h <= 320);
check(
  "尺寸超盒的高图按盒高缩",
  (() => {
    const t = shrink(solid(200, 900), 240, 320);
    return t.w <= 240 && t.h <= 320;
  })(),
);

section("shrink 混合像素");
// 2×2 上红下透：单列均色应对透明区不加黑（预乘平均后反预乘）
const halfAlpha = { w: 2, h: 2, rgba: new Uint8Array(16) };
halfAlpha.rgba.set([255, 0, 0, 255], 0); // (0,0) 红
halfAlpha.rgba.set([255, 0, 0, 255], 4); // (1,0) 红
// (0,1)/(1,1) 全透明黑
const mixed = shrink(halfAlpha, 1, 1);
const m = px(mixed, 0, 0);
check(
  "半透明均色保持红色相不渗黑",
  m[0] === 255 && m[1] === 0 && m[2] === 0 && m[3] === 128,
);
// alpha 均值: (255+255+0+0)/4 = 128 上下由面积加权浮点决定，放宽到 127..129
check("alpha 均值落在半程附近", m[3] >= 127 && m[3] <= 129);

section("cropRgba 场景框取窗");
// 4×4 红，裁 (1,1,2,2)：中心 2×2 全红
const cut = cropRgba(solid(4, 4), 1, 1, 2, 2);
eq("框内取窗尺寸", `${cut.w}x${cut.h}`, "2x2");
check(
  "框内像素保色",
  JSON.stringify(px(cut, 0, 0)) === JSON.stringify([255, 0, 0, 255]),
);
// 框窗口伸出画布：越界部分透明 padding
const pad = cropRgba(solid(4, 4), -1, -1, 4, 4);
eq("越界窗口尺寸照落", `${pad.w}x${pad.h}`, "4x4");
check("越界区透明", px(pad, 0, 0)[3] === 0);
check("画布内区保色", JSON.stringify(px(pad, 1, 1)) === JSON.stringify([255, 0, 0, 255]));

section("trimTopTransparent 修顶");
// 2 行透明垫 + 2 行红：修掉垫后内容顶到上缘
const padded = { w: 1, h: 4, rgba: new Uint8Array(16) };
padded.rgba.set([255, 0, 0, 255], 8);
padded.rgba.set([255, 0, 0, 255], 12);
const trimmed = trimTopTransparent(padded);
eq("透明垫行数被修掉", trimmed.h, 2);
check("修顶后首行是内容", px(trimmed, 0, 0)[3] === 255);
eq("无透明垫原样返回", trimTopTransparent(solid(2, 2)).h, 2);

finish();
