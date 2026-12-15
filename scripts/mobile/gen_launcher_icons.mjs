// 安卓启动图标生成：public/logo.png -> android/app/src/main/res/ 各密度 mipmap PNG。
// logo 含透明区，自绘合成：自适应前景（v26+）保留透明由背景层垫黑，legacy/round 在
// 黑底上合成（round 裁成圆形透明角）。用法：node scripts/gen_launcher_icons.mjs

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../extract/core/png.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOGO = join(root, "public", "logo.png");
const RES = join(root, "android", "app", "src", "main", "res");

// ---------------------------------------------------------------- PNG 解码（RGBA8 非隔行）

function decodePng(bytes) {
  if (bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("非 PNG");
  let pos = 8;
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0,
    interlace = 0;
  const idat = [];
  while (pos < bytes.length) {
    const len = bytes.readUInt32BE(pos);
    const type = bytes.toString("latin1", pos + 4, pos + 8);
    const body = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(`不支持的 PNG 形态: depth=${bitDepth} color=${colorType} interlace=${interlace}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8Array(width * height * 4);
  // 逐行反滤波（None/Sub/Up/Average/Paeth）
  const prev = new Uint8Array(stride);
  const line = new Uint8Array(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a),
      pb = Math.abs(p - b),
      pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    line.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      if (ft === 1) line[x] = (line[x] + a) & 0xff;
      else if (ft === 2) line[x] = (line[x] + b) & 0xff;
      else if (ft === 3) line[x] = (line[x] + ((a + b) >> 1)) & 0xff;
      else if (ft === 4) line[x] = (line[x] + paeth(a, b, c)) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * bpp;
      const d = (y * width + x) * 4;
      rgba[d] = line[s];
      rgba[d + 1] = line[s + 1];
      rgba[d + 2] = line[s + 2];
      rgba[d + 3] = bpp === 4 ? line[s + 3] : 255;
    }
    prev.set(line);
  }
  return { rgba, width, height };
}

// ---------------------------------------------------------------- 缩放与合成

// 盒式面积平均重采样（支持放大/缩小，保持直 alpha）
function resample(src, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const sx = src.width / dstW;
  const sy = src.height / dstH;
  for (let dy = 0; dy < dstH; dy++) {
    const y0 = dy * sy;
    const y1 = (dy + 1) * sy;
    for (let dx = 0; dx < dstW; dx++) {
      const x0 = dx * sx;
      const x1 = (dx + 1) * sx;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        area = 0;
      for (let syi = Math.floor(y0); syi < Math.min(Math.ceil(y1), src.height); syi++) {
        const wy = Math.min(y1, syi + 1) - Math.max(y0, syi);
        if (wy <= 0) continue;
        for (let sxi = Math.floor(x0); sxi < Math.min(Math.ceil(x1), src.width); sxi++) {
          const wx = Math.min(x1, sxi + 1) - Math.max(x0, sxi);
          if (wx <= 0) continue;
          const w = wx * wy;
          const s = (syi * src.width + sxi) * 4;
          r += src.rgba[s] * w;
          g += src.rgba[s + 1] * w;
          b += src.rgba[s + 2] * w;
          a += src.rgba[s + 3] * w;
          area += w;
        }
      }
      const d = (dy * dstW + dx) * 4;
      out[d] = Math.round(r / area);
      out[d + 1] = Math.round(g / area);
      out[d + 2] = Math.round(b / area);
      out[d + 3] = Math.round(a / area);
    }
  }
  return { rgba: out, width: dstW, height: dstH };
}

// 居中贴图：logo 先按 ratio*canvas 缩放（保持长宽比取小边），再按底色合成。
// opts.base = null 保留透明背景（自适应前景，logo 直 alpha 原样）；
// opts.round = true 把底色裁成圆形（round 图标透明角）
function compose(src, size, ratio, { base = null, round = false } = {}) {
  const logoSize = Math.round(size * ratio);
  const scaled = resample(src, logoSize, logoSize);
  const out = new Uint8Array(size * size * 4);
  const off = Math.round((size - logoSize) / 2);
  const cx = size / 2;
  const [br, bg, bb] = base ?? [0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = (y * size + x) * 4;
      const lx = x - off;
      const ly = y - off;
      const inLogo = lx >= 0 && ly >= 0 && lx < logoSize && ly < logoSize;
      const inBase = base && (!round || (x + 0.5 - cx) ** 2 + (y + 0.5 - cx) ** 2 <= cx * cx);
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      if (inBase) {
        r = br;
        g = bg;
        b = bb;
        a = 255;
      }
      if (inLogo) {
        const s = (ly * logoSize + lx) * 4;
        if (base) {
          // 直 alpha 合成到底色：rgb*la + bg*(1-la)，不透明区不变
          const la = scaled.rgba[s + 3] / 255;
          r = Math.round(scaled.rgba[s] * la + br * (1 - la));
          g = Math.round(scaled.rgba[s + 1] * la + bg * (1 - la));
          b = Math.round(scaled.rgba[s + 2] * la + bb * (1 - la));
        } else {
          // 自适应前景：logo 直 alpha 原样保留
          r = scaled.rgba[s];
          g = scaled.rgba[s + 1];
          b = scaled.rgba[s + 2];
          a = scaled.rgba[s + 3];
        }
      }
      out[d] = r;
      out[d + 1] = g;
      out[d + 2] = b;
      out[d + 3] = a;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 产出

const logo = decodePng(readFileSync(LOGO));

const DENSITIES = [
  ["mdpi", 1],
  ["hdpi", 1.5],
  ["xhdpi", 2],
  ["xxhdpi", 3],
  ["xxxhdpi", 4],
];

// 自适应前景（v26+）：108dp 画布，logo 收进 66dp 安全区；透明背景由颜色资源垫黑
const FG_RATIO = 66 / 108;
// legacy：48dp 满幅黑底；round：48dp 圆形黑底
const LEGACY_RATIO = 0.72;
const ROUND_RATIO = 0.6;

for (const [dpi, scale] of DENSITIES) {
  const dir = join(RES, `mipmap-${dpi}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "ic_launcher_foreground.png"),
    encodePng(compose(logo, 108 * scale, FG_RATIO), 108 * scale, 108 * scale),
  );
  writeFileSync(
    join(dir, "ic_launcher.png"),
    encodePng(compose(logo, 48 * scale, LEGACY_RATIO, { base: [0, 0, 0] }), 48 * scale, 48 * scale),
  );
  writeFileSync(
    join(dir, "ic_launcher_round.png"),
    encodePng(compose(logo, 48 * scale, ROUND_RATIO, { base: [0, 0, 0], round: true }), 48 * scale, 48 * scale),
  );
  console.log(`[icon] mipmap-${dpi}: fg ${108 * scale}px / legacy ${48 * scale}px`);
}
console.log("[icon] 完成");
