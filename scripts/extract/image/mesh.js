// 立绘 mesh 拼装核心（平台无关纯函数）：9.8 起静态立绘按「散件装箱 + mesh 归位」存储——
// 人物/背景切成多边形碎块散装在贴图里，Mesh 顶点是碎块的归位坐标（y-up，单流交错
// pos(3×f32)+uv(2×f32)），三角索引把碎块 UV 映射回目标位置。烘焙期 CPU 栅格化重组，
// 运行时仍是普通 Sprite。_prefab 层的 RectTransform 提供各层矩形的合成几何。

/**
 * 解码 Unity Mesh 顶点流为 { pos, uv, indices }。
 * 通道约定（9.8 立绘 mesh 实测）：channel0 = position(dim3 f32 @0)、channel4 = UV(dim2 f32 @12)，
 * 单流交错，顶点步长 = 20B。索引按 m_IndexFormat 分流（0=u16，1=u32）。
 * @returns {{ pos: Float32Array, uv: Float32Array, indices: Uint16Array|Uint32Array, minX, minY, width, height }}
 *   pos/uv 为原始 mesh 坐标（y-up，未归一），width/height = AABB 尺寸
 */
export function decodeMesh(meshTree) {
  const vd = meshTree.m_VertexData;
  const channels = vd.m_Channels ?? [];
  // 步长由「offset+维度×格式宽」的最大值决定（实测 20B，但按通道表推导以兼容其他切法）
  const FORMAT_SIZE = [4, 2, 1, 1, 2, 2, 4]; // 0=f32 1=f16 2=u8 3=s8 4=u16 5=s16 6=分包小整型（按 4B 处理上限）
  let stride = 0;
  for (const c of channels) {
    if (!c.dimension) continue;
    const end = c.offset + c.dimension * (FORMAT_SIZE[c.format] ?? 4);
    if (end > stride) stride = end;
  }
  if (!stride) stride = 20;
  const data = new Uint8Array(vd.m_DataSize); // 拷出精确 ArrayBuffer（Buffer 池偏移陷阱）
  const f32 = new Float32Array(data.buffer);
  const f16 = new Uint16Array(data.buffer);
  const vc = vd.m_VertexCount;
  // 按通道表定位 position 与 UV（缺 UV 通道的 mesh 不构成拼装层）
  const posCh = channels.findIndex((c) => c.dimension === 3);
  const uvCh = channels.findIndex((c) => c.dimension === 2);
  if (posCh < 0 || uvCh < 0)
    throw new Error(
      `mesh 顶点流缺 position/UV 通道（pos=${posCh} uv=${uvCh}）`,
    );
  const pos = new Float32Array(vc * 3);
  const uv = new Float32Array(vc * 2);
  const posC = channels[posCh];
  const uvC = channels[uvCh];
  const readComp = (channel, vi, comp) => {
    const byte =
      vi * stride + channel.offset + comp * (FORMAT_SIZE[channel.format] ?? 4);
    if (channel.format === 0) return f32[byte >> 2];
    if (channel.format === 1) return f16toF32(f16[byte >> 1]);
    return data[byte] / 255;
  };
  for (let i = 0; i < vc; i++) {
    pos[i * 3] = readComp(posC, i, 0);
    pos[i * 3 + 1] = readComp(posC, i, 1);
    pos[i * 3 + 2] = readComp(posC, i, 2);
    uv[i * 2] = readComp(uvC, i, 0);
    uv[i * 2 + 1] = readComp(uvC, i, 1);
  }
  const idxBytes = new Uint8Array(meshTree.m_IndexBuffer);
  const indices =
    meshTree.m_IndexFormat === 1
      ? new Uint32Array(idxBytes.buffer)
      : new Uint16Array(idxBytes.buffer);
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < vc; i++) {
    const x = pos[i * 3],
      y = pos[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    pos,
    uv,
    indices,
    minX,
    minY,
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  };
}

function f16toF32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const m = h & 0x3ff;
  if (e === 0) return s ? -m * 2 ** -24 : m * 2 ** -24;
  if (e === 31) return m ? NaN : s ? -Infinity : Infinity;
  return (s ? -1 : 1) * (1 + m / 1024) * 2 ** (e - 15);
}

/**
 * mesh 层栅格化：把 mesh 归一化到 (0,0)-（width,height） 的层画布。mesh y-up，输出
 * 行序 top-down（行 0 = mesh 最高 y），行号翻转在此一次做清；UV v 轴（v=0 为贴图底行）
 * 在采样处翻转。实测基准：2b_2 人物层，翻转后与游戏内构图一致。
 * @param tex {w,h,rgba} 源贴图
 * @returns {w,h,rgba}
 */
export function rasterizeMeshLayer(mesh, tex) {
  const { pos, uv, indices, minX, minY, width: W, height: H } = mesh;
  const out = new Uint8Array(W * H * 4);
  // 双线性采样（游戏 GPU 同款滤波）：贴图里的抗锯齿 alpha 渐变边与放大插值都靠它保平滑
  const sample = (x, y, k) => {
    const cx = Math.min(tex.w - 1, Math.max(0, x));
    const cy = Math.min(tex.h - 1, Math.max(0, y));
    return tex.rgba[(cy * tex.w + cx) * 4 + k];
  };
  for (let t = 0; t < indices.length / 3; t++) {
    const a = indices[t * 3],
      b = indices[t * 3 + 1],
      c = indices[t * 3 + 2];
    const x0 = pos[a * 3] - minX,
      y0 = pos[a * 3 + 1] - minY;
    const x1 = pos[b * 3] - minX,
      y1 = pos[b * 3 + 1] - minY;
    const x2 = pos[c * 3] - minX,
      y2 = pos[c * 3 + 1] - minY;
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-9) continue;
    const yLo = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const yHi = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    const xLo = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const xHi = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    for (let py = yLo; py <= yHi; py++) {
      const row = H - 1 - py; // mesh y-up -> top-down
      for (let px = xLo; px <= xHi; px++) {
        const cx = px + 0.5,
          cy = py + 0.5;
        const w0 = ((x1 - cx) * (y2 - cy) - (x2 - cx) * (y1 - cy)) / area;
        const w1 = ((x2 - cx) * (y0 - cy) - (x0 - cx) * (y2 - cy)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const u = w0 * uv[a * 2] + w1 * uv[b * 2] + w2 * uv[c * 2];
        const v = w0 * uv[a * 2 + 1] + w1 * uv[b * 2 + 1] + w2 * uv[c * 2 + 1];
        const fx = Math.min(tex.w - 0.01, Math.max(0, u * tex.w - 0.5));
        const fy = Math.min(tex.h - 0.01, Math.max(0, (1 - v) * tex.h - 0.5));
        const sx = Math.floor(fx);
        const sy = Math.floor(fy);
        const wx = fx - sx;
        const wy = fy - sy;
        const di = (row * W + px) * 4;
        for (let k = 0; k < 4; k++) {
          const val =
            sample(sx, sy, k) * (1 - wx) * (1 - wy) +
            sample(sx + 1, sy, k) * wx * (1 - wy) +
            sample(sx, sy + 1, k) * (1 - wx) * wy +
            sample(sx + 1, sy + 1, k) * wx * wy;
          out[di + k] = Math.round(val);
        }
      }
    }
  }
  return { w: W, h: H, rgba: out };
}

/** 多层 alpha-over 到统一画布。layers = [{x, y, image}]，(x, y) 是层左上角在画布上的
 * 像素坐标（行序 top-down，先入者在下）。 */
export function compositeLayers(canvasW, canvasH, layers) {
  const out = new Uint8Array(canvasW * canvasH * 4);
  for (const layer of layers) {
    const { image } = layer;
    for (let py = 0; py < image.h; py++) {
      const cy = Math.round(layer.y + py);
      if (cy < 0 || cy >= canvasH) continue;
      for (let px = 0; px < image.w; px++) {
        const cx = Math.round(layer.x + px);
        if (cx < 0 || cx >= canvasW) continue;
        const si = (py * image.w + px) * 4;
        const a = image.rgba[si + 3];
        if (a === 0) continue;
        const di = (cy * canvasW + cx) * 4;
        const sa = a / 255;
        const da = out[di + 3] / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) continue;
        for (let k = 0; k < 3; k++)
          out[di + k] = Math.round(
            (image.rgba[si + k] * sa + out[di + k] * da * (1 - sa)) / oa,
          );
        out[di + 3] = Math.round(oa * 255);
      }
    }
  }
  return { w: canvasW, h: canvasH, rgba: out };
}

/** 裁到 alpha 内容包围盒（全透明返回 null）。返回 {x, y, w, h, rgba}，坐标为裁前像素位置。 */
export function cropAlpha(image) {
  const { w, h, rgba } = image;
  let minX = w,
    minY = h,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    out.set(
      rgba.subarray(
        ((minY + y) * w + minX) * 4,
        ((minY + y) * w + minX + cw) * 4,
      ),
      y * cw * 4,
    );
  }
  return { x: minX, y: minY, w: cw, h: ch, rgba: out };
}
