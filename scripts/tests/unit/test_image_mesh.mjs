// 立绘 mesh 拼装单测：合成 Mesh 顶点流 + 合成贴图逐字段复刻游戏读取语法，不依赖真实资产。
// 语义基准：9.8 立绘 mesh = 单流交错 pos(3×f32)+uv(2×f32)（stride 20B）、u16 索引、
// y-up 顶点（输出行序 top-down）、UV v=0 为贴图底行。
import { suite } from "../helpers/suite.mjs";
import {
  decodeMesh,
  rasterizeMeshLayer,
  compositeLayers,
  cropAlpha,
} from "../../extract/image/mesh.js";

const { check, eq, section, finish } = suite("立绘 mesh 拼装");

// 合成 mesh：一个 2×2 四边形（2 三角形），顶点 (0,0)-(2,2)，UV 覆盖贴图左下角 2×2 像素区
function syntheticMeshTree(pos, uv, indices) {
  const vc = pos.length / 3;
  const data = new Uint8Array(vc * 20);
  const f32 = new Float32Array(data.buffer);
  for (let i = 0; i < vc; i++) {
    f32[i * 5] = pos[i * 3];
    f32[i * 5 + 1] = pos[i * 3 + 1];
    f32[i * 5 + 2] = pos[i * 3 + 2];
    f32[i * 5 + 3] = uv[i * 2];
    f32[i * 5 + 4] = uv[i * 2 + 1];
  }
  const idx = new Uint8Array(indices.length * 2);
  new Uint16Array(idx.buffer).set(indices);
  return {
    m_VertexData: {
      m_Channels: [
        { stream: 0, offset: 0, format: 0, dimension: 3 },
        { stream: 0, offset: 0, format: 0, dimension: 0 },
        { stream: 0, offset: 0, format: 0, dimension: 0 },
        { stream: 0, offset: 0, format: 0, dimension: 0 },
        { stream: 0, offset: 12, format: 0, dimension: 2 },
      ],
      m_VertexCount: vc,
      m_DataSize: data,
    },
    m_IndexFormat: 0,
    m_IndexBuffer: idx,
  };
}

section("decodeMesh");
// 4 顶点：mesh y-up（v0 底左、v1 底右、v2 顶右、v3 顶左），UV 采样整张贴图
const meshTree = syntheticMeshTree(
  [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0],
  [0, 0, 1, 0, 1, 1, 0, 1],
  [0, 1, 2, 2, 3, 0],
);
const mesh = decodeMesh(meshTree);
eq("AABB 宽", mesh.width, 2);
eq("AABB 高", mesh.height, 2);
eq("顶点数", mesh.pos.length / 3, 4);
eq("索引数", mesh.indices.length, 6);
eq("minX 归位", mesh.minX, 0);
check("顶点 y 保留原值（翻转在栅格化层）", mesh.pos[3 * 3 + 1] === 2);

section("rasterizeMeshLayer");
// 4×4 贴图：像素 (x,y) 填充 [x, 0, 0, 255]，唯一非透明区为底行 y=3（v=1 顶行？——
// v=1 是贴图顶行（top-down 第 0 行）；这里用整图填充以检验双轴映射）
const tex = { w: 4, h: 4, rgba: new Uint8Array(4 * 4 * 4) };
for (let y = 0; y < 4; y++)
  for (let x = 0; x < 4; x++) {
    const i = (y * 4 + x) * 4;
    tex.rgba[i] = x * 60 + 10;
    tex.rgba[i + 1] = y * 60 + 5;
    tex.rgba[i + 3] = 255;
  }
const layer = rasterizeMeshLayer(mesh, tex);
eq("层宽", layer.w, 2);
eq("层高", layer.h, 2);
// mesh y-up：顶点 (0,0) 在层图底行（row 1）；像素中心 (0.5,0.5) → mesh (0.5,0.5) →
// uv (0.25,0.25) → 贴图连续坐标 (1.0,3.0)，双线性落在 2×2 邻域中点：r=(10+70)/2=40、g=(125+185)/2=155
check(
  "mesh 底左采样贴图底左（双轴翻转各自独立，双线性像素中心）",
  layer.rgba[(1 * 2 + 0) * 4] === 40 && layer.rgba[(1 * 2 + 0) * 4 + 1] === 155,
);
// 层 (1,0)（mesh 2,2 顶右）中心 → uv (0.75,0.75) → 贴图 (3.0,1.0)：r=160、g=(5+65)/2=35
check(
  "mesh 顶右采样贴图顶右",
  layer.rgba[(0 * 2 + 1) * 4] === 160 && layer.rgba[(0 * 2 + 1) * 4 + 1] === 35,
);
check(
  "全覆盖不透明",
  [0, 1, 2, 3].every((i) => layer.rgba[i * 4 + 3] === 255),
);

section("compositeLayers");
// 两层 alpha-over：底层全红不透明，上层半透明蓝盖住右半
const base = { w: 2, h: 2, rgba: new Uint8Array(2 * 2 * 4) };
for (let i = 0; i < 4; i++) {
  base.rgba[i * 4] = 255;
  base.rgba[i * 4 + 3] = 255;
}
const top = { w: 1, h: 2, rgba: new Uint8Array(1 * 2 * 4) };
for (let i = 0; i < 2; i++) {
  top.rgba[i * 4 + 2] = 255;
  top.rgba[i * 4 + 3] = 128;
}
const out = compositeLayers(3, 2, [
  { x: 0, y: 0, image: base },
  { x: 1, y: 0, image: top },
]);
eq("画布宽", out.w, 3);
check(
  "先入者在下：右列蓝红混合（a=128 叠红底 r≈127/b≈128）、左列纯红",
  out.rgba[(0 * 3 + 0) * 4] === 255 &&
    out.rgba[(0 * 3 + 1) * 4 + 2] === 128 &&
    out.rgba[(0 * 3 + 1) * 4] === 127,
);
check("层可越界落画布（右缘裁切不崩）", out.rgba[(0 * 3 + 2) * 4 + 2] === 0);

section("cropAlpha");
const img = { w: 4, h: 3, rgba: new Uint8Array(4 * 3 * 4) };
img.rgba[(1 * 4 + 2) * 4 + 3] = 255; // 唯一不透明点 (2,1)
const cropped = cropAlpha(img);
eq("裁切宽", cropped.w, 1);
eq("裁切高", cropped.h, 1);
eq("裁切 x", cropped.x, 2);
eq("裁切 y", cropped.y, 1);
check(
  "全透明返回 null",
  cropAlpha({ w: 2, h: 2, rgba: new Uint8Array(16) }) === null,
);

finish();
