// 纯静态立绘烘焙（平台无关）。9.8 起立绘 bundle 分两种形态：
// - 直出：bundle 内 1 Texture2D + 1 Sprite，贴图即整幅立绘（单层皮肤）；
// - 散件拼装：prefab（MeshImage 层级）+ 多个贴图 bundle（<名>_tex/<名>_rw_tex/...），
//   人物/背景切成多边形碎块散装，Mesh 顶点记录归位坐标（见 mesh.js）。prefab 的
//   RectTransform 给出各层矩形（合成几何）与 face 表情槽位（paintingface 差分对位）。
// 产物：<名>.image.json 元数据 + 立绘 PNG（+ faces/ 表情差分图）；运行时按 Sprite 呈现。
// PNG 编码由 pngEncode 注入（Node CLI），emitImage 负责贴图包内贴图的 ASTC 解码。

import { jsonBytes } from "../core/bytes.js";
import { isAstcFormat, decodeAstcRgba } from "../core/texture.js";
import {
  decodeMesh,
  rasterizeMeshLayer,
  compositeLayers,
  cropAlpha,
} from "./mesh.js";

// ASTC/通用贴图解码：与 emitImage 同一 ASTC 口径，但这里需要原始 rgba（供合成/表情
// 再编码），不走 emitImage 的文件字节出口。立绘贴图实测全部 ASTC，非 ASTC 显式报错。
async function decodeRgba(texInfo, bundle) {
  const tex = texInfo.object;
  if (isAstcFormat(tex.textureFormat)) {
    const { width, height, rgba } = await decodeAstcRgba(tex, bundle.manager);
    return { w: width, h: height, rgba };
  }
  throw new Error(
    `立绘贴图 ${texInfo.name} 非 ASTC 格式（${tex.textureFormat}），暂不支持`,
  );
}

/** 主 bundle 是否静态立绘 prefab（MeshImage 脚本在位，无 Cubism/SkeletonGraphic）。 */
export function isImagePrefab(bundle) {
  const scripts = bundle
    .byClass("MonoScript")
    .map((i) => bundle.readTypetree(i).m_ClassName);
  if (scripts.some((n) => n.includes("Cubism") || n === "SkeletonGraphic"))
    return false;
  return scripts.some((n) => n === "MeshImage");
}

/** 主 bundle 是否直出静态立绘（Texture2D+Sprite 在位，无骨架脚本）。 */
export function isImageBundle(bundle) {
  const scripts = bundle
    .byClass("MonoScript")
    .map((i) => bundle.readTypetree(i).m_ClassName);
  if (scripts.some((n) => n.includes("Cubism") || n === "SkeletonGraphic"))
    return false;
  return (
    bundle.byClass("Sprite").length > 0 &&
    bundle.byClass("Texture2D").length > 0
  );
}

// prefab 解析：MeshImage 层节点 + RectTransform 父链（UGUI 定位链真解，画面根本地系）。
// 立绘 prefab 结构（2b_2/duwei_2/suweiaitongmeng_3 三代实测）：一个根 MeshImage 挂在外部
// 场景上，其 anchoredPosition/localScale 是档案页摆位、不属于画面内容；内容层全在其
// 子树内（可经 layers 等拉伸锚点容器中转）。层矩形沿 m_Father 链逐级展开：子矩形尺寸 =
// 锚框尺寸 + sizeDelta（×自身 scale），pivot 落在锚点参考点（分离锚点取锚框中点）+
// anchoredPosition。根矩形 = pivot 框架（根的 anchor 无外部父可锚，不取）。节点名
// （GameObject）与贴图对象名一致。z 轴旋转未见于数据，出现时告警忽略。
export function parsePrefabLayers(prefab, warn = () => {}) {
  const scriptByPid = new Map();
  for (const info of prefab.byClass("MonoScript"))
    scriptByPid.set(String(info.pathID), prefab.readTypetree(info).m_ClassName);
  const nameByGo = new Map();
  for (const info of prefab.byClass("GameObject"))
    nameByGo.set(String(info.pathID), prefab.readTypetree(info).m_Name || "");
  const rectByPid = new Map();
  const goByRectPid = new Map();
  const transformOfGo = new Map();
  for (const info of prefab.byClass("RectTransform")) {
    const t = prefab.readTypetree(info);
    const goPid = String(t.m_GameObject?.m_PathID);
    rectByPid.set(String(info.pathID), t);
    goByRectPid.set(String(info.pathID), goPid);
    transformOfGo.set(goPid, String(info.pathID));
  }
  const meshImageByRect = new Map();
  for (const info of prefab.byClass("MonoBehaviour")) {
    const tree = prefab.readTypetree(info);
    if (scriptByPid.get(String(tree.m_Script?.m_PathID ?? "")) !== "MeshImage")
      continue;
    const rectPid = transformOfGo.get(String(tree.m_GameObject?.m_PathID ?? ""));
    if (rectPid) meshImageByRect.set(rectPid, tree);
  }

  // 沿父链逐级展开矩形到 rootPid 本地系（y-up，原点=根 pivot）。链断裂返回 null。
  const rectInRoot = (rectPid, rootPid) => {
    const chain = [];
    for (
      let cur = rectPid;
      cur && cur !== "0";
      cur = String(rectByPid.get(cur)?.m_Father?.m_PathID ?? "0")
    ) {
      chain.unshift(cur);
      if (cur === rootPid) break;
    }
    if (chain[0] !== rootPid) return null;
    const rt = rectByPid.get(rootPid);
    const rw = rt.m_SizeDelta?.x ?? 0;
    const rh = rt.m_SizeDelta?.y ?? 0;
    const rpX = rt.m_Pivot?.x ?? 0.5;
    const rpY = rt.m_Pivot?.y ?? 0.5;
    let rect = {
      x0: -rpX * rw,
      y0: -rpY * rh,
      x1: (1 - rpX) * rw,
      y1: (1 - rpY) * rh,
    };
    for (let i = 1; i < chain.length; i++) {
      const t = rectByPid.get(chain[i]);
      const pw = rect.x1 - rect.x0;
      const ph = rect.y1 - rect.y0;
      const sX = t.m_LocalScale?.x ?? 1;
      const sY = t.m_LocalScale?.y ?? 1;
      const w =
        (((t.m_AnchorMax?.x ?? 0.5) - (t.m_AnchorMin?.x ?? 0.5)) * pw +
          (t.m_SizeDelta?.x ?? 0)) *
        sX;
      const h =
        (((t.m_AnchorMax?.y ?? 0.5) - (t.m_AnchorMin?.y ?? 0.5)) * ph +
          (t.m_SizeDelta?.y ?? 0)) *
        sY;
      const px =
        rect.x0 +
        (((t.m_AnchorMin?.x ?? 0.5) + (t.m_AnchorMax?.x ?? 0.5)) / 2) * pw +
        (t.m_AnchoredPosition?.x ?? 0);
      const py =
        rect.y0 +
        (((t.m_AnchorMin?.y ?? 0.5) + (t.m_AnchorMax?.y ?? 0.5)) / 2) * ph +
        (t.m_AnchoredPosition?.y ?? 0);
      rect = {
        x0: px - (t.m_Pivot?.x ?? 0.5) * w,
        y0: py - (t.m_Pivot?.y ?? 0.5) * h,
        x1: 0,
        y1: 0,
      };
      rect.x1 = rect.x0 + w;
      rect.y1 = rect.y0 + h;
    }
    return rect;
  };

  // 根 = 父变换不在本 bundle 内的 MeshImage（三代实测均单根）
  const rootPids = [...meshImageByRect.keys()].filter(
    (pid) =>
      !rectByPid.has(String(rectByPid.get(pid).m_Father?.m_PathID ?? "0")),
  );
  if (rootPids.length !== 1)
    throw new Error(
      `prefab 根 MeshImage 不唯一（${rootPids.length} 个），无法真解层矩形`,
    );
  const rootPid = rootPids[0];
  const rootRect = rectInRoot(rootPid, rootPid);

  // 层清单：根子树 DFS 先序（= UGUI 绘制序，根最先 = 最底）
  const layers = [];
  const walk = (pid) => {
    const meshTree = meshImageByRect.get(pid);
    const t = rectByPid.get(pid);
    if (meshTree) {
      layers.push({
        name: (nameByGo.get(goByRectPid.get(pid)) || "").toLowerCase(),
        hasMesh: !!(meshTree.mMesh && String(meshTree.mMesh.m_PathID) !== "0"),
        rect: rectInRoot(pid, rootPid),
        // mesh 顶点归一空间（MeshImage.mRawSpriteSize）与 delta 偏移（见 meshInCanvas）
        raw: meshTree.mRawSpriteSize
          ? { x: meshTree.mRawSpriteSize.x, y: meshTree.mRawSpriteSize.y }
          : null,
        delta: { x: meshTree.delta_offset_x ?? 0, y: meshTree.delta_offset_y ?? 0 },
      });
    }
    const eulerZ = t.m_LocalEulerAnglesHint?.z ?? 0;
    if (Math.abs(eulerZ) > 0.5)
      warn(
        `节点 ${nameByGo.get(goByRectPid.get(pid))} 有 z 轴旋转 ${eulerZ.toFixed(1)}°，暂不支持`,
      );
    for (const c of t.m_Children ?? []) {
      const cPid = String(c.m_PathID);
      if (rectByPid.has(cPid)) walk(cPid);
    }
  };
  walk(rootPid);
  return {
    rootPid,
    rootName: (nameByGo.get(goByRectPid.get(rootPid)) || "").toLowerCase(),
    rootRect,
    layers,
    rectByPid,
    goByRectPid,
    nameByGo,
    rectInRoot,
  };
}

// face 表情槽位：GameObject 名 face 的节点矩形（根本地系真解），须挂在画面根子树内
// （2b_2/duwei_2/suweiaitongmeng_3 实测均为根直连子节点）。随父链展开，父级是否贴图
// 层不作要求。返回根本地系矩形。
export function parseFaceSlot(parsed, warn = () => {}) {
  for (const [pid] of parsed.rectByPid) {
    const goPid = parsed.goByRectPid.get(pid);
    if ((parsed.nameByGo.get(goPid) || "").toLowerCase() !== "face") continue;
    const rect = parsed.rectInRoot(pid, parsed.rootPid);
    if (!rect) {
      warn(
        `face 节点不在画面根 ${parsed.rootName} 子树内，表情层跳过`,
      );
      return null;
    }
    return rect;
  }
  return null;
}

/**
 * 直出烘焙（单层）：贴图即立绘，元数据指向主贴图。
 */
export async function bakeImage(
  id,
  bundle,
  displayName,
  { sink, emitImage, pngEncode, onProgress = () => {}, info = () => {} },
) {
  const texInfos = bundle.byClass("Texture2D");
  if (!texInfos.length) throw new Error("bundle 内无 Texture2D");
  const files = [];
  for (const [index, texInfo] of texInfos.entries()) {
    const { name, bytes } = await emitImage(texInfo, bundle);
    files.push(name);
    sink(name, bytes);
    onProgress(
      Math.round((90 * (index + 1)) / texInfos.length),
      `贴图 ${index + 1}/${texInfos.length}`,
    );
  }
  let mainIdx = 0;
  for (let i = 1; i < texInfos.length; i++) {
    if (
      texInfos[i].object.width * texInfos[i].object.height >
      texInfos[mainIdx].object.width * texInfos[mainIdx].object.height
    )
      mainIdx = i;
  }
  const main = texInfos[mainIdx].object;
  // 侧栏缩略图：直出形态从主贴图解码后盒滤波缩小（散件拼装路径在 bakeImageFromPrefab 出 <id>.thumb.png）
  if (pngEncode) {
    const { w, h, rgba } = await decodeRgba(texInfos[mainIdx], bundle);
    const thumb = shrink({ w, h, rgba }, 240, 320);
    sink(`${id}.thumb.png`, await pngEncode(thumb.rgba, thumb.w, thumb.h));
  }
  const meta = {
    type: "image",
    name: displayName || id,
    file: files[mainIdx],
    width: main.width,
    height: main.height,
  };
  sink(`${id}.image.json`, jsonBytes(meta, null, 2));
  onProgress(100, "完成");
  info(`  立绘: ${meta.name}（${main.width}×${main.height}）`);
  return meta;
}

// mesh 顶点从 rawSpriteSize 空间映射到根本地系画布（MeshImage.OnPopulateMesh 反汇编
// 语义）：x' = (vx + delta_offset_x) × rectW / rawW，(0,0)+delta 对齐矩形 min 角。
// rawSpriteSize 是 MeshImage 序列化字段（懒初始化 = mesh bounds+1），顶点按它归一而非
// mesh AABB：mesh 内容只占 raw 空间一角时（suweiaitongmeng_3 背景 mesh 2047×832 ⊂
// raw 2048×1246）映射后不成矩形拉伸；旧代皮肤 raw=矩形，系数 1 与直出等价。矩形沿
// 父链展开已含各级 scale，节点自身 scale 不进顶点映射。
export function meshInCanvas(mesh, rect, raw, delta) {
  const kx = raw?.x > 0 ? (rect.x1 - rect.x0) / raw.x : 1;
  const ky = raw?.y > 0 ? (rect.y1 - rect.y0) / raw.y : 1;
  const ox = rect.x0 + (delta?.x ?? 0) * kx;
  const oy = rect.y0 + (delta?.y ?? 0) * ky;
  const pos = new Float32Array(mesh.pos.length);
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < mesh.pos.length; i += 3) {
    const x = ox + mesh.pos[i] * kx;
    const y = oy + mesh.pos[i + 1] * ky;
    pos[i] = x;
    pos[i + 1] = y;
    pos[i + 2] = mesh.pos[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    pos,
    uv: mesh.uv,
    indices: mesh.indices,
    minX,
    minY,
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
  };
}

// 盒滤波缩小（源像素面积加权平均，预乘 alpha 抗透明边渗色）：缩略图生成用，
// 双线性直采样在高倍缩小下走样；尺寸已不超过上限时原样返回
export function shrink(src, maxW, maxH) {
  const k = Math.min(1, maxW / src.w, maxH / src.h);
  if (k >= 1) return { w: src.w, h: src.h, rgba: src.rgba };
  const dw = Math.max(1, Math.round(src.w * k));
  const dh = Math.max(1, Math.round(src.h * k));
  const out = new Uint8Array(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const y0 = (dy / dh) * src.h;
    const y1 = ((dy + 1) / dh) * src.h;
    for (let dx = 0; dx < dw; dx++) {
      const x0 = (dx / dw) * src.w;
      const x1 = ((dx + 1) / dw) * src.w;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        acc = 0;
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const wx = Math.min(x1, sx + 1) - Math.max(x0, sx);
          const wgt = wx * wy;
          const i = (Math.min(sy, src.h - 1) * src.w + Math.min(sx, src.w - 1)) * 4;
          const pa = src.rgba[i + 3] / 255;
          r += src.rgba[i] * pa * wgt;
          g += src.rgba[i + 1] * pa * wgt;
          b += src.rgba[i + 2] * pa * wgt;
          a += src.rgba[i + 3] * wgt;
          acc += wgt;
        }
      }
      const di = (dy * dw + dx) * 4;
      const pa = acc > 0 ? a / acc / 255 : 0;
      // 预乘平均后按目标 alpha 反预乘还原 RGB
      out[di] = pa > 0 ? Math.round((r / acc / 255 / pa) * 255) : 0;
      out[di + 1] = pa > 0 ? Math.round((g / acc / 255 / pa) * 255) : 0;
      out[di + 2] = pa > 0 ? Math.round((b / acc / 255 / pa) * 255) : 0;
      out[di + 3] = Math.round(pa * 255);
    }
  }
  return { w: dw, h: dh, rgba: out };
}

// 像素裁切（越界部分落透明 padding）：缩略图按场景框取窗用，框窗口可伸出画布
// （游戏视口同语义，框外是空场）
export function cropRgba(src, x, y, w, h) {
  const out = new Uint8Array(w * h * 4);
  // 源∩目标求交（目标系=框窗口，源=画布），逐行搬
  const sx0 = Math.max(0, x);
  const sy0 = Math.max(0, y);
  const sx1 = Math.min(src.w, x + w);
  const sy1 = Math.min(src.h, y + h);
  for (let sy = sy0; sy < sy1; sy++) {
    const row = (sy - y) * w + (sx0 - x);
    const from = (sy * src.w + sx0) * 4;
    src.rgba.subarray(from, from + (sx1 - sx0) * 4).forEach((v, i) => {
      out[row * 4 + i] = v;
    });
  }
  return { w, h, rgba: out };
}

// 修掉顶部全透明行（框窗口伸出画布上缘时 pad 出的空场，如 compact 变体的框 y<0）：
// dock 卡片视口按顶对齐裁切，内容须锚到上缘，脸才不会被空垫推出窗外
export function trimTopTransparent(img) {
  let top = 0;
  for (; top < img.h; top++) {
    const row = img.rgba.subarray(top * img.w * 4, (top + 1) * img.w * 4);
    let drawn = false;
    for (let i = 3; i < row.length; i += 4)
      if (row[i] > 8) {
        drawn = true;
        break;
      }
    if (drawn) break;
  }
  if (top === 0) return img;
  if (top >= img.h) return img;
  const h = img.h - top;
  const rgba = new Uint8Array(img.w * h * 4);
  rgba.set(img.rgba.subarray(top * img.w * 4));
  return { w: img.w, h, rgba };
}

// dock 缩略图取景（4:5.36 ≈ dock 卡 ship_icon 视口 216×289pt）：缩放档 = 作者根摆位
// scale（meta.frame，作者按卡片构图调的实数据），取景中心 = 脸槽位（faceSlot）中心锚
// (0.5, 0.35)（实机截图校准）；无作者摆位退脸槽位 1.8 倍窗（同脸宽占比的经验值），
// 无脸槽位退编队框等场景窗，最后整幅缩小。窗口伸出画布落透明 padding（游戏视口同
// 语义），随后修掉顶部全透明行
const DOCK_VIEW_W = 216;
const DOCK_VIEW_H = 289;
const FACE_ANCHOR_X = 0.5;
const FACE_ANCHOR_Y = 0.35;
const THUMB_FRAME_NAMES = ["biandui", "info", "pifu", "duihua", "kanban"];
const THUMB_ASPECT = DOCK_VIEW_H / DOCK_VIEW_W;

function thumbWindow(cropped, frames, faceSlot, frame) {
  const s = frame?.scale;
  if (faceSlot && s > 0) {
    const w = DOCK_VIEW_W / s;
    const h = DOCK_VIEW_H / s;
    return cropRgba(
      cropped,
      Math.round(faceSlot.x + faceSlot.w / 2 - w * FACE_ANCHOR_X),
      Math.round(faceSlot.y + faceSlot.h / 2 - h * FACE_ANCHOR_Y),
      Math.round(w),
      Math.round(h),
    );
  }
  if (faceSlot) {
    const w = faceSlot.w * 1.8;
    return cropRgba(
      cropped,
      Math.round(faceSlot.x + faceSlot.w / 2 - w * FACE_ANCHOR_X),
      Math.round(faceSlot.y + faceSlot.h / 2 - (w * THUMB_ASPECT) * FACE_ANCHOR_Y),
      Math.round(w),
      Math.round(w * THUMB_ASPECT),
    );
  }
  const frame2 = THUMB_FRAME_NAMES.map((name) =>
    frames.find((f) => f.name === name),
  ).find(Boolean);
  if (!frame2) return null;
  return cropRgba(cropped, frame2.x, frame2.y, frame2.w, frame2.h);
}

function thumbFromFrames(cropped, frames, faceSlot, frame) {
  const windowed = thumbWindow(cropped, frames, faceSlot, frame);
  return windowed ? trimTopTransparent(windowed) : null;
}

// 贴图双线性拉伸到目标尺寸（层矩形与贴图分辨率不一致时的直出层路径；游戏端同为双线性）
function stretch(tex, w, h) {
  const out = new Uint8Array(w * h * 4);
  const sample = (x, y, k) => {
    const cx = Math.min(tex.w - 1, Math.max(0, x));
    const cy = Math.min(tex.h - 1, Math.max(0, y));
    return tex.rgba[(cy * tex.w + cx) * 4 + k];
  };
  for (let py = 0; py < h; py++) {
    const fy = Math.min(
      tex.h - 0.01,
      Math.max(0, ((py + 0.5) / h) * tex.h - 0.5),
    );
    const y0 = Math.floor(fy);
    const wy = fy - y0;
    for (let px = 0; px < w; px++) {
      const fx = Math.min(
        tex.w - 0.01,
        Math.max(0, ((px + 0.5) / w) * tex.w - 0.5),
      );
      const x0 = Math.floor(fx);
      const wx = fx - x0;
      const di = (py * w + px) * 4;
      for (let k = 0; k < 4; k++) {
        const v =
          sample(x0, y0, k) * (1 - wx) * (1 - wy) +
          sample(x0 + 1, y0, k) * wx * (1 - wy) +
          sample(x0, y0 + 1, k) * (1 - wx) * wy +
          sample(x0 + 1, y0 + 1, k) * wx * wy;
        out[di + k] = Math.round(v);
      }
    }
  }
  return { w, h, rgba: out };
}

// paintingface 表情差分：bundle 内命名 1..N 的小脸图，按槽位对位落盘（编号序）
async function bakeFaces(
  faceBundle,
  faceCanvas,
  { sink, pngEncode, onProgress, info },
) {
  const texInfos = faceBundle.byClass("Texture2D");
  const faces = [];
  for (const [index, texInfo] of texInfos.entries()) {
    const tree = faceBundle.readTypetree(texInfo);
    const { w: width, h: height, rgba } = await decodeRgba(texInfo, faceBundle);
    const fname = `faces/${tree.m_Name}.png`;
    sink(fname, await pngEncode(rgba, width, height));
    faces.push({
      name: String(tree.m_Name),
      file: fname,
      x: faceCanvas?.x ?? 0,
      y: faceCanvas?.y ?? 0,
      // 槽位缩放后尺寸（游戏把脸图拉伸到节点矩形），挂载端按此尺寸呈现
      w: faceCanvas?.w ?? width,
      h: faceCanvas?.h ?? height,
    });
    onProgress(
      90 + Math.round((8 * (index + 1)) / Math.max(1, texInfos.length)),
      `表情 ${index + 1}/${texInfos.length}`,
    );
  }
  faces.sort(
    (a, b) => Number(a.name) - Number(b.name) || a.name.localeCompare(b.name),
  );
  if (faces.length) info(`  表情差分: ${faces.length} 张 -> faces/`);
  return faces;
}

/**
 * 散件拼装烘焙：prefab 层级 + 各贴图 bundle -> 完整立绘 PNG（+ faces 表情差分图）。
 * @param parts [{name: bundle 名, bundle: Bundle}] 与 prefab 同源的贴图包
 * @param faceBundle paintingface/<名> 的 Bundle（缺省 null，无表情层）
 * @param pngEncode (rgba, w, h) => Uint8Array
 * @returns meta { type:"image", name, file, width, height, faceSlot?, faces? }
 */
export async function bakeImageFromPrefab(
  id,
  prefab,
  parts,
  faceBundle,
  bgBundle,
  displayName,
  {
    sink,
    pngEncode,
    onProgress = () => {},
    info = () => {},
    warn = () => {},
    expression = null,
  },
) {
  // 各贴图包解码：贴图 + mesh（emitImage 的解码口径复用：经 bundle.manager 直解）
  const decoded = [];
  for (const part of parts) {
    const texInfos = part.bundle.byClass("Texture2D");
    if (!texInfos.length) continue;
    const texInfo = texInfos[0];
    const texTree = part.bundle.readTypetree(texInfo);
    const tex = await decodeRgba(texInfo, part.bundle);
    decoded.push({
      name: part.name,
      texName: (texTree.m_Name || "").toLowerCase(),
      tex,
      meshes: part.bundle
        .byClass("Mesh")
        .map((m) => decodeMesh(part.bundle.readTypetree(m))),
    });
  }
  if (!decoded.length) throw new Error("贴图包内无 Texture2D");

  // 层节点解析（父链真解，画面根本地系）+ 贴图包匹配（节点名 ↔ 贴图对象名）；
  // 单贴图包兜底任意失配节点
  const parsed = parsePrefabLayers(prefab, warn);
  const orderedLayers = [];
  for (const layer of parsed.layers) {
    let part = decoded.find((d) => d.texName === layer.name);
    if (!part && decoded.length === 1) part = decoded[0];
    if (!part) {
      warn(`prefab 层 ${layer.name} 无匹配贴图包，跳过`);
      continue;
    }
    layer.tex = part.tex;
    layer.mesh = layer.hasMesh ? (part.meshes[0] ?? null) : null;
    orderedLayers.push(layer);
  }
  if (!orderedLayers.length) throw new Error("prefab 层与贴图包全部失配");

  // 层内容包围盒（根本地系）：mesh 层 = 顶点变换后 AABB，无 mesh 层 = 层矩形
  // （mesh 顶点按 rawSpriteSize 空间映射进矩形，见 meshInCanvas）
  for (const layer of orderedLayers) {
    if (layer.mesh) {
      layer.meshCanvas = meshInCanvas(layer.mesh, layer.rect, layer.raw, layer.delta);
      layer.bounds = {
        x0: layer.meshCanvas.minX,
        y0: layer.meshCanvas.minY,
        x1: layer.meshCanvas.minX + layer.meshCanvas.width,
        y1: layer.meshCanvas.minY + layer.meshCanvas.height,
      };
      layer.image = rasterizeMeshLayer(layer.meshCanvas, layer.tex);
    } else {
      layer.bounds = layer.rect;
      layer.image = stretch(
        layer.tex,
        Math.round(layer.rect.x1 - layer.rect.x0),
        Math.round(layer.rect.y1 - layer.rect.y0),
      );
    }
  }

  // 画布 = 根矩形 ∪ 各层内容包围盒（根本地系，y-up）
  const minX = Math.min(
    parsed.rootRect.x0,
    ...orderedLayers.map((l) => l.bounds.x0),
  );
  const minY = Math.min(
    parsed.rootRect.y0,
    ...orderedLayers.map((l) => l.bounds.y0),
  );
  const maxX = Math.max(
    parsed.rootRect.x1,
    ...orderedLayers.map((l) => l.bounds.x1),
  );
  const maxY = Math.max(
    parsed.rootRect.y1,
    ...orderedLayers.map((l) => l.bounds.y1),
  );
  const W = Math.ceil(maxX - minX);
  const H = Math.ceil(maxY - minY);
  // 合成：parsePrefabLayers 的 DFS 先序即 UGUI 绘制序（根最先 = 最底），
  // 各层按内容包围盒落画布
  let composite = compositeLayers(
    W,
    H,
    orderedLayers.map((layer) => ({
      x: Math.round(layer.bounds.x0 - minX),
      y: Math.round(maxY - layer.bounds.y1),
      image: layer.image,
    })),
  );

  // 档案页背景（模板 bg 字段 -> bg/star_level_bg_<id>）：不合成进画布，独立落盘
  // （<id>.image.bg.png）。游戏档案页该背景是 staticBg 独立全屏层，铺满屏幕而非画布，
  // 画布外露出的正是它；合成进画布会把背景裁在画布框内，与游戏构图不符
  let bgFile = null;
  if (bgBundle) {
    const bgInfo = bgBundle.byClass("Texture2D")[0];
    if (bgInfo) {
      const bg = await decodeRgba(bgInfo, bgBundle);
      bgFile = `${id}.image.bg.png`;
      sink(bgFile, await pngEncode(bg.rgba, bg.w, bg.h));
    } else {
      warn("背景包内无 Texture2D，背景跳过");
    }
  }

  // face 槽位（根本地系）-> 画布像素（top-down 上缘 = maxY - 矩形上缘）
  const faceRect = parseFaceSlot(parsed, warn);
  let faceCanvas = null;
  if (faceRect) {
    faceCanvas = {
      x: Math.round(faceRect.x0 - minX),
      y: Math.round(maxY - faceRect.y1),
      w: Math.round(faceRect.x1 - faceRect.x0),
      h: Math.round(faceRect.y1 - faceRect.y0),
    };
  }

  // 根矩形 -> 画布像素（top-down）：游戏档案页摆位的锚框（运行时按根摆位映射视口用）
  const rootRectCanvas = {
    x: Math.round(parsed.rootRect.x0 - minX),
    y: Math.round(maxY - parsed.rootRect.y1),
    w: Math.round(parsed.rootRect.x1 - parsed.rootRect.x0),
    h: Math.round(parsed.rootRect.y1 - parsed.rootRect.y0),
  };

  // 场景目标框（frameContain 子节点，内容局部系）：各场景显示时框选的裁切窗口。
  // C# PaintingScaler 按框宽高比适配容器、立绘随框映射进视口（libil2cpp UpdatePaintings
  // 反汇编实证）；运行时按框裁切取景对齐游戏侧构图。框判据 = 内容子树外、父为恒等
  // 普通 Transform（frameContain）的矩形
  const frames = [];
  {
    const subtree = new Set();
    const walkSub = (pid) => {
      if (subtree.has(pid)) return;
      subtree.add(pid);
      for (const c of parsed.rectByPid.get(pid)?.m_Children ?? []) {
        const cPid = String(c.m_PathID);
        if (parsed.rectByPid.has(cPid)) walkSub(cPid);
      }
    };
    walkSub(parsed.rootPid);
    for (const info of prefab.byClass("RectTransform")) {
      const pid = String(info.pathID);
      if (subtree.has(pid)) continue;
      const t = prefab.readTypetree(info);
      const father = String(t.m_Father?.m_PathID ?? "0");
      if (father === "0" || parsed.rectByPid.has(father)) continue;
      const name = (parsed.nameByGo.get(String(t.m_GameObject?.m_PathID)) || "").toLowerCase();
      if (!name) continue;
      const w = t.m_SizeDelta?.x ?? 0;
      const h = t.m_SizeDelta?.y ?? 0;
      if (Math.abs((t.m_LocalScale?.x ?? 1) - 1) > 0.01)
        warn(`场景框 ${name} 带缩放，暂按无缩放处理`);
      // 框矩形在根局部 y-up（原点=根 pivot）-> 画布 top-down
      const px = t.m_Pivot?.x ?? 0.5;
      const py = t.m_Pivot?.y ?? 0.5;
      const cx = t.m_AnchoredPosition?.x ?? 0;
      const cy = t.m_AnchoredPosition?.y ?? 0;
      frames.push({
        name,
        x: Math.round(cx - px * w - minX),
        y: Math.round(maxY - (cy + (1 - py) * h)),
        w: Math.round(w),
        h: Math.round(h),
      });
    }
  }

  // alpha 裁切（去掉画布边缘的层矩形留白）+ face 坐标平移
  const cropped = cropAlpha(composite);
  if (!cropped) throw new Error("合成结果全透明");
  if (faceCanvas) {
    faceCanvas.x -= cropped.x;
    faceCanvas.y -= cropped.y;
  }
  rootRectCanvas.x -= cropped.x;
  rootRectCanvas.y -= cropped.y;
  for (const f of frames) {
    f.x -= cropped.x;
    f.y -= cropped.y;
  }

  // 落盘
  // 输出名带 .image 段：与 spine 贴图（<纹理名>.png，Windows 大小写不敏感会与 <id>.png 互踩）隔离
  const file = `${id}.image.png`;
  sink(file, await pngEncode(cropped.rgba, cropped.w, cropped.h));
  // 侧栏缩略图（游戏 dock 卡同款取景：作者摆位 scale + 脸槽位锚点，盒滤波缩到
  // 320×428 盒内），scanModels 以 <id>.thumb.png 在位为准
  const rootRt = parsed.rectByPid.get(parsed.rootPid);
  const windowed =
    thumbFromFrames(cropped, frames, faceCanvas, {
      scale: rootRt?.m_LocalScale?.x,
    }) ?? cropped;
  const thumb = shrink(windowed, 320, 428);
  sink(`${id}.thumb.png`, await pngEncode(thumb.rgba, thumb.w, thumb.h));
  onProgress(88, "立绘合成");
  const meta = {
    type: "image",
    name: displayName || id,
    file,
    width: cropped.w,
    height: cropped.h,
  };
  if (faceCanvas) meta.faceSlot = faceCanvas;
  // 游戏档案页摆位（根 RectTransform 原值）：ax/ay = anchoredPosition（UGUI 参考系，
  // y-up），scale = localScale，pivot = 根 pivot；rect = 根矩形在合成画布内的 top-down
  // 像素框（运行时把画布按摆位映射进视口）。无摆位数据的历史产物运行时退回 contain
  {
    const rootRt = parsed.rectByPid.get(parsed.rootPid);
    meta.frame = {
      ax: rootRt.m_AnchoredPosition?.x ?? 0,
      ay: rootRt.m_AnchoredPosition?.y ?? 0,
      scale: rootRt.m_LocalScale?.x ?? 1,
      pivotX: rootRt.m_Pivot?.x ?? 0.5,
      pivotY: rootRt.m_Pivot?.y ?? 0.5,
      rect: rootRectCanvas,
    };
  }
  if (bgFile) meta.bgFile = bgFile;
  if (frames.length) meta.frames = frames;
  if (faceBundle && faceCanvas) {
    const faces = await bakeFaces(faceBundle, faceCanvas, {
      sink,
      pngEncode,
      onProgress,
      info,
    });
    if (faces.length) meta.faces = faces;
  }
  // 表情映射（ship_skin_expression.kinds，词条类别 → 脸名）：缺词条换不了脸，空映射不落字段
  if (expression && Object.keys(expression).length) meta.expressions = expression;
  sink(`${id}.image.json`, jsonBytes(meta, null, 2));
  onProgress(100, "完成");
  info(
    `  立绘: ${meta.name}（${cropped.w}×${cropped.h}，${orderedLayers.length} 层${faceCanvas ? "，含表情槽位" : ""}）`,
  );
  return meta;
}
