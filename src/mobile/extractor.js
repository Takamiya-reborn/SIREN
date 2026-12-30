// 提取编排：加载一个皮肤 = 缓存命中（秒级水合）或实时提取（Shizuku 读 bundle ->
// 内存提取 -> 产物进 FileStore）。blob 字节在提取完成即释放，全程只驻留会话产物。
//
// 桥无关：bundle 字节经 readBundle 流式回调拼接，上游换成内嵌 adb 桥时本模块不动。

import { extractSkin } from "../../scripts/extract/api.js";
import { readTemplateByPainting } from "../../scripts/lua/lua.js";
import { readBundle, sizeOf } from "./shizuku.js";
import { pngEncode } from "./pngEncode.js";
import { fileStore, sessionUrl } from "./fileStore.js";
import { loadLuaSources } from "./lua.js";
import { detectAstcSupport } from "./astcTexture.js";
import { CATALOG } from "../catalog.js";

// 模型 id -> 角色目录名（与 api.js 同规则）
const charName = (id) => id.replace(/_\d+$/, "");

// bundle 整读：sizeOf 先行，预分配单缓冲直填（分块数组+整拼会双倍占用峰值内存，
// 40MB 级 spine bundle 在 WebView 里就是 OOM 距离）
const readWhole = async (path, onProgress) => {
  const size = await sizeOf(path);
  const out = new Uint8Array(size);
  await readBundle(path, {
    onChunk: (bytes, p) => {
      out.set(bytes, p.offset - bytes.length);
      onProgress?.(p);
    },
  });
  return out;
};

// 静态立绘散件包清单（设备依赖表闭包，与桌面 extract.js 同源）；闭包缺失回退
// 同名 _tex（单层皮肤等价）。paintingSizes 为设备侧在盘对账（_hx 沿管线约定剔除）
function staticPartsFor(id, depManifest, paintingSizes) {
  const deps = depManifest.get(`painting/${id}`) ?? [];
  const parts = deps
    .filter(
      (d) =>
        d.startsWith("painting/") &&
        !d.includes("_hx") &&
        paintingSizes.has(d.slice(9)),
    )
    .map((d) => d.slice(9));
  return parts.length ? parts : [`${id}_tex`];
}

// 档案页背景包名：目录条目 bgBundle 优先（img 条目/基底条目），双形态 alt 侧无
// catalog 条目回退模板 bg 字段（star_level_bg_<bg> 同构造，与桌面 extract.js 同源）
function resolveBgName(id, lua) {
  let bgName =
    CATALOG.entries.find((e) => e.painting === id)?.bgBundle ?? null;
  if (!bgName && lua?.shipSkinTemplate) {
    try {
      const bg = readTemplateByPainting(lua.shipSkinTemplate, id)?.bg;
      if (bg) bgName = `star_level_bg_${bg}`;
    } catch {}
  }
  return bgName;
}

/**
 * 确保一个皮肤的产物就绪并返回挂载入口。
 * @param {string} id 皮肤 bundle 名（changeskin 转场即 action 名）
 * @param {object} ctx 设备侧资源上下文（manifest.js 提供）：{ gameRoot,
 *   bundles: Map<名, {size, dir}>, paintingSizes/faceSizes/bgSizes: Map<名, size>,
 *   depManifest: Map<"painting/<名>", 依赖名[]> }
 * @param {fn} onProgress (pct, label) 进度回调
 * @returns { sessionId, virtualRoot, meta } virtualRoot 供挂载层作 model URL 基座；
 *   meta.image = 静态立绘产物是否在会话内（动态皮肤的静态退化 / img 条目本体）
 */
export async function ensureSkin(id, ctx, onProgress, waitContext = null) {
  let activeCtx = ctx;
  const dir = id.startsWith("changeskin") ? id : `${charName(id)}/${id}`;
  const resolveMeta = (c) => {
    const bundles = c?.bundles ?? new Map();
    const paintingSizes = c?.paintingSizes ?? new Map();
    const entry = bundles.get(id);
    const isImageSkin = !!c && !entry && paintingSizes.has(id);
    const bundleSize = c
      ? isImageSkin
        ? (paintingSizes.get(id) ?? 0)
        : (entry?.size ?? 0)
      : null;
    const textureMode = isImageSkin
      ? "png"
      : detectAstcSupport()
        ? "astc"
        : "png";
    return { entry, isImageSkin, bundleSize, textureMode };
  };

  let { entry, isImageSkin, bundleSize, textureMode } = resolveMeta(activeCtx);

  // 1) cacheDir 命中：直接水合（跳过提取，消除冷启动卡顿；离线或后台索引同步中同样可秒开）。
  //    缓存可挂载性：astc 产物仅在支持直通的运行时可挂，且历史块行逆序旧缓存需弃用重提
  //    （消除块内上下颠倒毛刺）；png 产物恒可挂
  const hit = await fileStore.hydrate(dir, bundleSize);
  if (hit) {
    const hasAstc = fileStore.hasAstcTextures(hit);
    const hasLegacyAstc = hasAstc && fileStore.astcBlockOrder(hit) === "legacy";
    if ((textureMode === "astc" || !hasAstc) && !hasLegacyAstc) {
      console.info(`[extract] 缓存命中 ${dir}（${fileStore.sessionFileCount(hit)} 个产物）`);
      // meta 形态与实时提取路径对齐（App.vue 读 meta.type 选入口文件）：缓存路径
      // 无提取 meta，按产物文件名判别（spine 入口 <id>.spine.json、L2D 入口
      // <id>.model3.json、静态立绘入口 <id>.image.json）；image 标记静态退化在会话
      const hasImage = fileStore.sessionHasFile(hit, `${id}.image.json`);
      return {
        sessionId: hit,
        virtualRoot: sessionUrl(hit, dir),
        cached: true,
        meta: {
          type: fileStore.sessionHasFile(hit, `${id}.spine.json`)
            ? "spine"
            : fileStore.sessionHasFile(hit, `${id}.model3.json`)
              ? "l2d"
              : "image",
          image: hasImage,
          // 侧栏缩略图（静态立绘烘焙随产物落 <id>.thumb.png，缓存命中路径同在）
          thumb: fileStore.sessionHasFile(hit, `${id}.thumb.png`),
        },
      };
    }
    console.info(
      `[extract] 弃缓存 ${dir}（${hasLegacyAstc ? "升级旧块序 ASTC 缓存" : "astc 产物遇不支持运行时"}）`,
    );
    fileStore.revoke(hit);
  }

  // 未命中本地缓存且后台设备同步尚在进行中：无缝等后台索引就绪再提取，不误报离线
  if (!activeCtx && waitContext) {
    activeCtx = await waitContext();
    ({ entry, isImageSkin, bundleSize, textureMode } = resolveMeta(activeCtx));
  }

  if (!activeCtx) {
    throw new Error("未连接 Shizuku，仅可打开本地已缓存的皮肤");
  }
  if (!isImageSkin && !entry) {
    throw new Error(`设备未找到该皮肤资源（${id}）`);
  }

  const {
    gameRoot,
    bundles = new Map(),
    paintingSizes = new Map(),
    faceSizes = new Map(),
    bgSizes = new Map(),
    depManifest = new Map(),
  } = activeCtx;

  // 2) 实时提取：bundle 字节 -> 内存 -> 释放
  // 重提取前清掉该皮肤的旧缓存目录（弃缓存与未命中共用此路径）：旧产物名/textureMode
  // 切换/副烘增减都会让产物集变化，不清则旧文件永留磁盘成孤儿。经写盘队列串行，
  // 新会话的落盘写排在删除之后，无需在此等待
  fileStore.purge(dir);
  const resEntry = bundles.get(`${id}_res`);
  onProgress?.(0, "读取 bundle");
  console.info(
    `[extract] 开始 ${id}（主 bundle ${Math.round(bundleSize / 1024 / 1024)}MB，textureMode ${textureMode}）`,
  );
  let mainBundleBytes = isImageSkin
    ? await readWhole(`${gameRoot}/AssetBundles/painting/${id}`, (p) =>
        onProgress?.(Math.round(p.pct * 0.08), "读取 bundle"),
      )
    : await readWhole(`${gameRoot}/${entry.dir}/${id}`, (p) =>
        onProgress?.(Math.round(p.pct * 0.08), "读取 bundle"),
      );
  let resBundleBytes = resEntry
    ? await readWhole(`${gameRoot}/${resEntry.dir}/${id}_res`, (p) =>
        onProgress?.(Math.round(8 + p.pct * 0.02), "读取依赖包"),
      )
    : null;
  // lua 烘焙源不分形态加载：spine 的显示名与 dragData 也走 ship_skin_template/spinepaintingconst
  const lua = await loadLuaSources();

  const sessionId = fileStore.open(dir, bundleSize);
  const sink = (d, rel, bytes) => fileStore.put(sessionId, rel, bytes);
  // 主形态烘焙映射进宏进度 10-75：管线内部自带 0-100 段（L2D 贴图/动作、spine 骨架/贴图），
  // 直接透传会与后面的副烘段串联倒卷（进度条从 100 跳回个位数）
  const progress = (pct, label) =>
    onProgress?.(Math.round(10 + pct * 0.65), label);
  let meta;
  try {
    meta = await extractSkin({
      id,
      mainBundleBytes,
      resBundleBytes,
      textureMode,
      lua,
      includeInventory: false,
      pngEncode,
      bundlePath: isImageSkin
        ? `${gameRoot}/AssetBundles/painting/${id}`
        : `${gameRoot}/${entry.dir}/${id}`,
      sink,
      onProgress: progress,
      warn: (msg) => console.warn(`[extract] ${msg}`),
      info: (msg) => console.info(`[extract] ${msg}`),
    });
  } catch (e) {
    // 失败即刻回收：内存会话 blob 释放 + 半成品目录整删（meta 未落盘不会被水合，
    // 重试 purge 与启动清扫本会兜底，这里提前清省掉磁盘占用窗口）
    fileStore.revoke(sessionId);
    fileStore.purge(dir);
    throw e;
  }
  // 主包字节即刻释放（置空解引用）：静态侧副烘只驻留立绘闭包字节（峰值内存两段错开）
  mainBundleBytes = null;
  resBundleBytes = null;

  // 带静态退化的动态皮肤：静态侧随主形态一次产出（painting/<id> prefab 在设备索引
  // 即副烘一次，产物落同一目录——数据驱动，双形态 alt 侧没有 catalog 条目也覆盖）。
  // img 条目主包即 prefab，不重烘。副烘失败不拖垮主形态（动态产物已就绪，仅静态缺）
  let sideBaked = false;
  if (!isImageSkin && !id.startsWith("changeskin") && paintingSizes.has(id)) {
    // 副烘素材/烘焙占宏进度 75-100：散件包按个数均分 75-81，prefab 83-85，
    // 副烘管线 0-100 映射 85-100
    try {
      onProgress?.(75, "静态立绘");
      const parts = staticPartsFor(id, depManifest, paintingSizes);
      const paintingParts = [];
      for (const [idx, part] of parts.entries()) {
        paintingParts.push({
          name: part,
          bytes: await readWhole(`${gameRoot}/AssetBundles/painting/${part}`, (p) =>
            onProgress?.(
              Math.round(75 + ((idx + p.pct / 100) * 6) / parts.length),
              `静态立绘·${part}`,
            ),
          ),
        });
      }
      onProgress?.(81, "静态立绘·表情与背景");
      const faceBundleBytes = faceSizes.has(id)
        ? await readWhole(`${gameRoot}/AssetBundles/paintingface/${id}`)
        : null;
      const bgName = resolveBgName(id, lua);
      const bgBundleBytes =
        bgName && bgSizes.has(bgName)
          ? await readWhole(`${gameRoot}/AssetBundles/bg/${bgName}`)
          : null;
      if (!paintingParts.length)
        throw new Error(`缺少立绘贴图包（${id}_tex 等）`);
      await extractSkin({
        id,
        mainBundleBytes: await readWhole(
          `${gameRoot}/AssetBundles/painting/${id}`,
          (p) => onProgress?.(Math.round(83 + p.pct * 0.02), "静态立绘·prefab"),
        ),
        paintingParts,
        faceBundleBytes,
        bgBundleBytes,
        textureMode: "png",
        lua,
        skinRef: id,
        pngEncode,
        bundlePath: `${gameRoot}/AssetBundles/painting/${id}`,
        sink,
        onProgress: (pct, label) =>
          onProgress?.(Math.round(85 + pct * 0.15), `静态立绘·${label}`),
        warn: (msg) => console.warn(`[extract] ${msg}`),
        info: (msg) => console.info(`[extract] ${msg}`),
      });
      sideBaked = true;
      console.info(`[extract] 静态退化副烘完成: ${id}`);
    } catch (e) {
      console.warn(`[extract] 静态退化副烘失败（动态形态不受影响）: ${e?.message ?? e}`);
    }
  }

  // bundle 字节在函数返回后由 GC 回收（产物已入 Blob，无需显式释放手段）
  await fileStore.seal(sessionId);
  return {
    sessionId,
    virtualRoot: sessionUrl(sessionId, dir),
    meta: {
      ...meta,
      image: meta.type === "image" || sideBaked,
      // 侧栏缩略图（主形态或静态退化副烘产出 <id>.thumb.png 即登记）
      thumb: fileStore.sessionHasFile(sessionId, `${id}.thumb.png`),
    },
  };
}

/** 旧会话回收（换挂揭幕完成后调用）：只动 blob，不动引擎对象 */
export const releaseSession = (sessionId) => fileStore.revoke(sessionId);
