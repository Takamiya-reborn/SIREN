// 清单三态（App 内）：设备 bundle 列表（Shizuku 桥）+ 目录来源决议（src/mobile/catalog.js：
// IDB 生成产物 -> 对账不一致即重排，随包 Lua 基线离线可完成）-> 填充 src/catalog.js 的
// 同一组 reactive 结构，侧栏零改动。三态映射对齐桌面语义：
//   ready  = 产物就绪（缓存水合/本会话已提取）-> 进 MODELS，侧栏转绿可加载
//   cached = 设备有 bundle 未提取 -> 点击触发提取（M5 接线）
//   remote = 设备无资源 -> 不可用
// _hx 和谐变体沿用管线约定：设备侧整层剔除。

import { ref } from "vue";
import { Capacitor } from "@capacitor/core";
import { CATALOG, MODELS } from "../catalog.js";
import {
  parseImagePaintings,
  parseLive2dNames,
  parseSpinePaintings,
  readBundleNames,
} from "../../scripts/catalog_core.js";
import { resolveCatalog, regenCatalog } from "./catalog.js";
import { fileStore } from "./fileStore.js";
import { idbGet, idbPut } from "./lua.js";
import { setThumbDeviceContext } from "./thumbLoader.js";
import {
  GAME_PACKAGES,
  findGameRoot,
  listApkAssets,
  listDir,
  readFileBytes,
  readGameIndex,
  readIndexText,
  readText,
  sizeOf,
} from "./shizuku.js";

const APK_SHIPYARDICON_PREFIX = "assets/AssetBundles/shipyardicon/";

/** 联合构建船坞小图索引：先铺游戏 APK 内置历史小图，再用外部热更新目录覆盖同名项 */
async function loadShipyardIcons(gameRoot, pkg) {
  const icons = new Map();
  let apkCount = 0;
  let hotfixCount = 0;
  const pkgs = pkg ? [pkg] : GAME_PACKAGES;
  for (const p of pkgs) {
    try {
      const { apks = [], entries = [] } = await listApkAssets(
        p,
        APK_SHIPYARDICON_PREFIX,
      );
      for (const [name, apkIdx, entryName] of entries) {
        const apkPath = apks[apkIdx];
        if (!apkPath) continue;
        icons.set(name.toLowerCase(), { source: "apk", apkPath, entryName });
        apkCount++;
      }
      if (apkCount > 0) break;
    } catch {}
  }
  if (gameRoot) {
    try {
      for (const e of await listDir(`${gameRoot}/AssetBundles/shipyardicon`)) {
        if (e.isFile && !e.name.endsWith("_hx")) {
          icons.set(e.name.toLowerCase(), {
            source: "file",
            path: `${gameRoot}/AssetBundles/shipyardicon/${e.name}`,
          });
          hotfixCount++;
        }
      }
    } catch (e) {
      console.warn("[manifest] shipyardicon 热更新目录读取失败", e);
    }
  }
  return { icons, apkCount, hotfixCount };
}

/** 设备侧资源上下文（提取编排消费）：{ gameRoot, bundles: Map<名, {size, dir}>,
 * paintingSizes/faceSizes/bgSizes: Map<名, size>, depManifest: Map<"painting/<名>", 依赖名[]> } */
const DEP_CACHE_KEY = "depManifestCache";

let deviceCtx = null;
let offlineMode = false;
let initPromise = null;

/** 后台设备索引同步中状态（首屏未完成前供 UI 提示与点新皮时无缝衔接） */
export const manifestLoading = ref(false);

export function getDeviceContext() {
  return deviceCtx;
}

export function isOfflineMode() {
  return offlineMode;
}

export function waitManifestReady() {
  return initPromise ?? Promise.resolve();
}

/** 仅保留 painting/ 键的精简依赖表（移动端唯一消费的键段，过滤掉其余 95% 无关 bundle 依赖） */
export function filterPaintingDeps(depMap) {
  const out = new Map();
  for (const [key, deps] of depMap ?? []) {
    if (typeof key === "string" && key.startsWith("painting/")) {
      out.set(key, Array.isArray(deps) ? deps : []);
    }
  }
  return out;
}

/** 依赖清单缓存命中判据：需同时匹配 dependencies 文件大小与 hashes.csv CRC32 */
export function depCacheMatches(cached, depSize, crc32) {
  return (
    !!cached &&
    Array.isArray(cached.entries) &&
    cached.size === depSize &&
    cached.crc32 === (crc32 ?? "")
  );
}

/** 离线模式下按本地磁盘缓存实时刷新目录条目可用状态（删除/清空缓存后立即同步侧栏） */
export async function refreshOfflineStates() {
  if (!offlineMode) return;
  const cachedSkins = await fileStore.listCachedSkins();
  const cachedIds = new Set(
    cachedSkins.filter((s) => !s.isChangeSkin).map((s) => s.id),
  );
  CATALOG.entries = CATALOG.entries.map((e) => ({
    ...e,
    state: cachedIds.has(e.painting) ? "cached" : "remote",
  }));
}

// hashes.csv 行匹配：paintingface/<名> 与 bg/<名> 段（与桌面 pull_bundles.js readFaceIndex/
// readBgIndex 同语义）；hashes.csv 不含 painting/ 段，静态立绘主索引在 hashes-painting.csv
const parseFaceIndex = (csv) => parseIndexRows(csv, "paintingface");
const parseBgIndex = (csv) => parseIndexRows(csv, "bg");

function parseIndexRows(csv, prefix) {
  const sizes = new Map();
  for (const line of csv.split("\n")) {
    const m = line.match(new RegExp(`^${prefix}/([^,]+),(\\d+)`));
    if (m) sizes.set(m[1], Number(m[2]));
  }
  return sizes;
}

// hashes-painting.csv 全部条目 -> Map<名, size>（<名> 裸名 prefab + <名>_tex/<名>_rw_tex
// 等散件贴图包混在同一目录；与桌面 pull_bundles.js readPaintingIndex 同语义）
function parsePaintingIndex(csv) {
  return parseIndexRows(csv, "painting");
}

/** 目录对象落 CATALOG：state 按设备 bundle 现状合并。首灌清空 MODELS 重填（就绪
 * 条目由 markReady 注入）；重排重灌传 resetReady=false——期间用户可能已拉取皮肤，
 * markReady 登记的就绪条目不得被清掉 */
function applyCatalog(catalog, bundles, index, resetReady = true) {
  CATALOG.version = catalog?.version ?? "";
  if (resetReady) MODELS.splice(0, MODELS.length);
  CATALOG.entries = (catalog?.entries ?? []).map((e) => ({
    ...e,
    state: resourceState(e, bundles, index),
  }));
}

// 设备资源在盘判定（对齐桌面 classifyState 的 cached 语义）：
// 动态条目看主 bundle（live2d/spinepainting 目录名）；img 条目看静态侧闭包
// （painting prefab + 散件贴图包 + 档案页背景包，与桌面 bundlesReady 的 img 闭包同约定）
function resourceState(entry, bundles, index) {
  if (bundles.has(entry.painting)) return "cached";
  if (!entry.img) return "remote";
  const { paintingSizes, bgSizes, depManifest } = index;
  if (!paintingSizes?.has(entry.painting)) return "remote";
  const parts = depManifest?.get(`painting/${entry.painting}`) ?? [];
  const texParts = parts.length
    ? parts.filter((d) => d.startsWith("painting/") && !d.includes("_hx"))
    : [`${entry.painting}_tex`];
  if (texParts.some((d) => !paintingSizes.has(d.slice(9)))) return "remote";
  if (entry.bgBundle && !bgSizes?.has(entry.bgBundle)) return "remote";
  return "cached";
}

// 设备依赖表（AssetBundles/dependencies，CompatibilityAssetBundleManifest）：仅缓存与消费
// painting/ 键段（约几十 KB）。先核对文件大小 + hashes.csv CRC32，命中直接从 IDB 秒读，
// 跳过数 MB UnityFS 读取与解压；游戏更新后再自动重解刷新。
async function readDependencyManifest(gameRoot, crc32) {
  const depPath = `${gameRoot}/AssetBundles/dependencies`;
  try {
    const depSize = await sizeOf(depPath);
    const cached = await idbGet(DEP_CACHE_KEY).catch(() => null);
    if (depCacheMatches(cached, depSize, crc32)) {
      return new Map(cached.entries);
    }
    const { loadBundleFromBytes } = await import("../../scripts/extract/core/bundle.js");
    const bytes = await readFileBytes(depPath);
    const bundle = await loadBundleFromBytes(bytes);
    const info = bundle.byClass("MonoBehaviour")[0];
    if (!info) return new Map();
    const tree = bundle.readTypetree(info);
    const raw = new Map();
    for (let i = 0; i < (tree.m_Keys ?? []).length; i++)
      raw.set(tree.m_Keys[i], tree.m_Values[i]?.m_Dependencies ?? []);
    const filtered = filterPaintingDeps(raw);
    idbPut(DEP_CACHE_KEY, {
      size: depSize,
      crc32: crc32 ?? "",
      entries: [...filtered.entries()],
    }).catch(() => {});
    return filtered;
  } catch (e) {
    console.warn(`[manifest] 依赖表解析失败（${e.message}），散件闭包退化`, e);
    return new Map();
  }
}

/**
 * 初始化设备清单（非阻塞首屏）：
 * 1) 先从 IDB 与本地缓存目录秒读已有目录与已缓存皮肤，让用户 ~0.1s 即可操作本地缓存皮肤；
 * 2) 后台连接 Shizuku 扫描游戏目录、索引与依赖表（未更新时跳过依赖包解压），完成后原地刷新侧栏状态。
 */
export function initManifest() {
  if (!Capacitor.isNativePlatform()) return Promise.resolve();
  initPromise = runInitManifest();
  return initPromise;
}

async function runInitManifest() {
  manifestLoading.value = true;
  try {
    // 1) 秒级预填充：先读 IDB 已存目录 + 本地已缓存皮肤，无需等 Shizuku 即可浏览与打开缓存皮肤
    const [savedCatalog, cachedSkins] = await Promise.all([
      idbGet("catalogJson").catch(() => null),
      fileStore.listCachedSkins().catch(() => []),
    ]);
    const cachedIds = new Set(
      cachedSkins.filter((s) => !s.isChangeSkin).map((s) => s.id),
    );
    if (savedCatalog?.entries?.length) {
      CATALOG.version = savedCatalog.version ?? "";
      CATALOG.entries = savedCatalog.entries.map((e) => ({
        ...e,
        state: cachedIds.has(e.painting) ? "cached" : "remote",
      }));
    } else if (cachedIds.size) {
      CATALOG.version = "";
      CATALOG.entries = [...cachedIds].map((id) => ({
        painting: id,
        name: id,
        state: "cached",
      }));
    }

    // 2) 后台探测 Shizuku 与游戏目录
    const root = await findGameRoot();
    if (!root) {
      offlineMode = true;
      deviceCtx = null;
      // 无 Shizuku 时仍尝试直接读取游戏安装包内置小图，离线也可补全未缓存的缩略图
      const { icons: apkIcons, apkCount } = await loadShipyardIcons(null, null);
      setThumbDeviceContext(apkIcons.size ? { shipyardIcons: apkIcons } : null);
      console.info(
        `[manifest] 离线模式（未连接 Shizuku）：本地已缓存 ${cachedIds.size} 套皮肤，目录 ${CATALOG.entries.length} 条，安装包内置小图 ${apkCount} 张`,
      );
      return;
    }
    offlineMode = false;
    // 设备侧 bundle 双目录：L2D 在 AssetBundles/live2d/、spine 在 AssetBundles/spinepainting/
    //（含 <painting>_res 依赖对）。bundles: Map<名字, {size, dir}>，提取编排按 dir 拼路径。
    // 静态立绘 bundle（painting/paintingface/bg 三目录）不进本表：裸名 prefab 与动态主包
    // 撞名，改由索引 Maps（paintingSizes 等）承载，提取编排按固定目录拼路径
    const bundles = new Map();
    for (const [dir, entries] of [
      ["AssetBundles/live2d", await listDir(`${root.root}/AssetBundles/live2d`)],
      ["AssetBundles/spinepainting", await listDir(`${root.root}/AssetBundles/spinepainting`)],
    ]) {
      for (const e of entries) {
        if (e.isFile && !e.name.endsWith("_hx"))
          bundles.set(e.name, { size: e.size, dir });
      }
    }
    // hashes.csv 数 MB 级，一次读全：CRC 对账 + spine/face/bg 名单段。L2D 名单走
    // hashes-live2d.csv（与桌面 pull_bundles --index 同款类别索引；实测 0.0.1620 设备的
    // hashes.csv 总索引不含 live2d/ 段），文件缺失再兜底解析总索引的 live2d/ 行
    let deviceIndex = null;
    let spineIndex = new Map();
    let paintingSizes = new Map();
    let faceSizes = new Map();
    let bgSizes = new Map();
    try {
      const { text, crc32, spineIndex: names } = await readGameIndex(root.root);
      spineIndex = names;
      faceSizes = parseFaceIndex(text);
      bgSizes = parseBgIndex(text);
      let live2dNames = [];
      try {
        live2dNames = readBundleNames(await readIndexText(`${root.root}/hashes-live2d.csv`));
      } catch {
        // 老版本把 live2d 并进总索引时才有内容，缺失即空
        live2dNames = parseLive2dNames(text);
      }
      if (!live2dNames.length)
        console.warn("[manifest] live2d 名单为空（两处索引都没有 live2d/ 行）");
      deviceIndex = {
        crc32,
        live2dNames,
        spinePaintings: parseSpinePaintings(text),
      };
    } catch (e) {
      console.warn("[manifest] hashes.csv 读取失败（spine 名单与目录对账缺失）", e);
    }
    // 静态立绘索引（painting/ 类别专属索引，缺失 = 老客户端，静态形态整体不落）
    let imagePaintings = new Set();
    if (deviceIndex) {
      try {
        const paintingCsv = await readIndexText(`${root.root}/hashes-painting.csv`);
        paintingSizes = parsePaintingIndex(paintingCsv);
        imagePaintings = parseImagePaintings(paintingCsv);
      } catch {
        console.info("[manifest] hashes-painting.csv 缺失，静态立绘条目不落");
      }
    }
    // 依赖表（散件闭包源）：按文件大小+总索引 CRC 命中本地缓存时跳过 UnityFS 解压
    const depManifest = await readDependencyManifest(root.root, deviceIndex?.crc32);
    // imageParts：painting/<名> 的依赖闭包（剥前缀、剔 _hx），静态立绘散件清单
    const imageParts = new Map();
    for (const [key, deps] of depManifest) {
      if (!key.startsWith("painting/")) continue;
      const list = deps
        .filter((d) => d.startsWith("painting/") && !d.includes("_hx"))
        .map((d) => d.slice(9));
      if (list.length) imageParts.set(key.slice(9), list);
    }
    if (deviceIndex) {
      deviceIndex.imagePaintings = imagePaintings;
      deviceIndex.imageParts = imageParts;
    }
    // 版本串（Live2D 资源版本，桌面管线同款 version-live2d.txt）；缺失按未知处理
    if (deviceIndex) {
      try {
        deviceIndex.version = (await readText(`${root.root}/version-live2d.txt`)).trim();
      } catch {
        deviceIndex.version = "";
      }
    }
    // 游戏竖版卡图索引（APK 内置历史小图 + 外部热更新目录优先覆盖）：供侧栏按视野懒加载
    const {
      icons: shipyardIcons,
      apkCount,
      hotfixCount,
    } = await loadShipyardIcons(root.root, root.pkg);
    deviceCtx = {
      gameRoot: root.root,
      bundles,
      spineIndex,
      paintingSizes,
      faceSizes,
      bgSizes,
      depManifest,
      shipyardIcons,
    };
    setThumbDeviceContext(deviceCtx);
    const indexCtx = { paintingSizes, bgSizes, depManifest };

    if (deviceIndex) {
      const { catalog, needsRegen } = await resolveCatalog(deviceIndex);
      // resetReady=false：保留用户在后台同步期间从本地缓存秒开的 MODELS 会话
      applyCatalog(catalog, bundles, indexCtx, false);
      console.info(
        `[manifest] 设备 bundle ${bundles.size} 个（spine 名单 ${spineIndex.size}，painting 索引 ${paintingSizes.size}，shipyardicon ${shipyardIcons.size}[APK ${apkCount}/热更 ${hotfixCount}]），目录 ${CATALOG.entries.length} 条（版本 ${CATALOG.version || "未知"}）`,
      );
      // 后台重排：重排完成把新目录重灌 CATALOG（MODELS 就绪条目保留，state 重算）
      if (needsRegen) {
        regenCatalog(deviceIndex).then((next) => {
          if (next) applyCatalog(next, bundles, indexCtx, false);
        });
      }
    } else {
      applyCatalog(null, bundles, indexCtx, false);
      console.info(
        `[manifest] 设备 bundle ${bundles.size} 个，目录不可用（无对账信号，侧栏空）`,
      );
    }
  } finally {
    manifestLoading.value = false;
  }
}

/** 产物就绪登记：提取/水合完成后把条目转入 MODELS（侧栏转绿可加载）。静态退化产物
 * 在盘时随条目登记 staticUrl（App.vue 的动态立绘开关据此挂当前侧静态立绘）；侧栏
 * 缩略图在盘时随条目登记 thumb（SkinTab 竖版卡立绘位，缺省退占位块） */
export function markReady(id, name, url, staticUrl = null, thumb = null) {
  const entry = { id, name, url };
  if (staticUrl) entry.staticUrl = staticUrl;
  if (thumb) entry.thumb = thumb;
  const i = MODELS.findIndex((m) => m.id === id);
  if (i >= 0) MODELS.splice(i, 1, entry);
  else MODELS.push(entry);
}

/** 随会话内存回收同步摘除失效 MODELS 条目（回退为已缓存状态，再点直接水合） */
export function unmarkReadyBySessions(sessionIds) {
  if (!sessionIds?.length) return;
  const set = new Set(sessionIds);
  for (let i = MODELS.length - 1; i >= 0; i--) {
    const url = MODELS[i]?.url ?? "";
    if (!url.startsWith("siren://")) continue;
    const sid = url.slice("siren://".length, url.indexOf("/", "siren://".length));
    if (set.has(sid)) MODELS.splice(i, 1);
  }
}
