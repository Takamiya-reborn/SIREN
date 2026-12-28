// 静态立绘 prefab 结构审计：dump MeshImage 层级树（矩形展开、scale、mesh 在位）、
// 各贴图包的 Texture2D/Mesh 清单与 AABB，复算烘焙匹配，定位散件错位层。
// 用法: node scripts/tests/probe/image_prefab.mjs <painting名>
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadBundleFromBytes } from "../../extract/core/bundle.js";
import { decodeMesh } from "../../extract/image/mesh.js";
import { parsePrefabLayers, meshInCanvas } from "../../extract/image/bake.js";

const BUNDLE_DIR = ".tmp/bundles";
const name = process.argv[2];
if (!name) {
  console.error("用法: node scripts/tests/probe/image_prefab.mjs <painting名>");
  process.exit(1);
}

const load = async (p) =>
  loadBundleFromBytes(new Uint8Array(readFileSync(p)));
const prefab = await load(join(BUNDLE_DIR, `${name}_painting`));

// 贴图包与 extract.js 同源：依赖闭包（catalog painting/ 段缺失时退同名 _tex 清单探测）
const partFiles = [];
for (const f of ["tex", "rw_tex", "bj1_tex", "bj2_tex"]) {
  try {
    readFileSync(join(BUNDLE_DIR, `${name}_${f}`));
    partFiles.push(`${name}_${f}`);
  } catch {}
}

const parsed = parsePrefabLayers(prefab, (m) => console.warn("[warn]", m));
const parts = [];
for (const pf of partFiles) {
  const b = await load(join(BUNDLE_DIR, pf));
  const tex = b.byClass("Texture2D").map((i) => {
    const t = b.readTypetree(i);
    return { name: t.m_Name, w: t.m_Width, h: t.m_Height };
  });
  const meshes = b.byClass("Mesh").map((i) => {
    const tree = b.readTypetree(i);
    const m = decodeMesh(tree);
    return {
      name: tree.m_Name,
      verts: m.pos.length / 3,
      tris: m.indices.length / 3,
      minX: Math.round(m.minX),
      minY: Math.round(m.minY),
      w: m.width,
      h: m.height,
      raw: m,
    };
  });
  parts.push({ file: pf, tex, meshes });
}
// 层装配与 bakeImageFromPrefab 同口径：贴图名匹配 + mesh 挂载
for (const layer of parsed.layers) {
  const hit = parts.find((p) =>
    p.tex.some((t) => t.name.toLowerCase() === layer.name),
  );
  if (!hit) continue;
  layer.part = hit;
  layer.mesh = layer.hasMesh ? (hit.meshes[0]?.raw ?? null) : null;
}

console.log("=== 层级树（根本地系，y-up） ===");
const rootRect = parsed.rootRect;
console.log(
  `root=${parsed.rootName} rect=[${fmtRect(rootRect)}] layers=${parsed.layers.length}`,
);
for (const l of parsed.layers) {
  console.log(
    `  ${l.name.padEnd(24)} mesh=${l.hasMesh ? "Y" : "n"} part=${l.part?.file ?? "-"} scale=(${l.scaleX},${l.scaleY}) rect=[${fmtRect(l.rect)}]`,
  );
  if (l.mesh) {
    const canvas = meshInCanvas(l.mesh, l.rect, l.raw, l.delta);
    console.log(
      `      meshAABB@root=[${canvas.minX.toFixed(0)},${canvas.minY.toFixed(0)} ${canvas.width}x${canvas.height}]`,
    );
  }
}

console.log("=== 贴图包 ===");
for (const p of parts) {
  for (const t of p.tex) console.log(`  ${p.file}: tex ${t.name} ${t.w}x${t.h}`);
  for (const m of p.meshes)
    console.log(
      `  ${p.file}: mesh ${m.name} v=${m.verts} tri=${m.tris} localAABB=[${m.minX},${m.minY} ${m.w}x${m.h}]`,
    );
}

console.log("=== 匹配复算 ===");
for (const l of parsed.layers) {
  const hit = parts.find((p) =>
    p.tex.some((t) => t.name.toLowerCase() === l.name),
  );
  console.log(`  ${l.name} -> ${hit ? hit.file : "无匹配（单包兜底才可救）"}`);
}

function fmtRect(r) {
  if (!r) return "null";
  return `${r.x0.toFixed(0)},${r.y0.toFixed(0)}..${r.x1.toFixed(0)},${r.y1.toFixed(0)} (${(r.x1 - r.x0).toFixed(0)}x${(r.y1 - r.y0).toFixed(0)})`;
}
