// 清单三态（App 内）：设备 bundle 列表（Shizuku 桥）+ 目录来源决议（src/mobile/catalog.js：
// IDB 生成产物 -> 对账不一致即重排，随包 Lua 基线离线可完成）-> 填充 src/catalog.js 的
// 同一组 reactive 结构，侧栏零改动。三态映射对齐桌面语义：
//   ready  = 产物就绪（缓存水合/本会话已提取）-> 进 MODELS，侧栏转绿可加载
//   cached = 设备有 bundle 未提取 -> 点击触发提取（M5 接线）
//   remote = 设备无资源 -> 不可用
// _hx 和谐变体沿用管线约定：设备侧整层剔除。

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
import { idbGet } from "./lua.js";
import {
  findGameRoot,
  listDir,
  readFileBytes,
  readGameIndex,
  readIndexText,
  readText,
} from "./shizuku.js";

/** 设备侧资源上下文（提取编排消费）：{ gameRoot, bundles: Map<名, {size, dir}>,
 * paintingSizes/faceSizes/bgSizes: Map<名, size>, depManifest: Map<"painting/<名>", 依赖名[]> } */
let deviceCtx = null;
let offlineMode = false;

export function getDeviceContext() {
  return deviceCtx;
}

export function isOfflineMode() {
  return offlineMode;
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

// 设备依赖表（AssetBundles/dependencies，CompatibilityAssetBundleManifest）：bundle 名 ->
// 依赖 bundle 名数组。字节进内存解析（与桌面 readDependenciesManifest 同构，浏览器侧无
// node:fs，走 loadBundleFromBytes）。文件缺失/解析失败返回空表（散件闭包退化为只拉 <名>_tex）。
async function readDependencyManifest(gameRoot) {
  try {
    const { loadBundleFromBytes } = await import("../../scripts/extract/core/bundle.js");
    const bytes = await readFileBytes(`${gameRoot}/AssetBundles/dependencies`);
    const bundle = await loadBundleFromBytes(bytes);
    const info = bundle.byClass("MonoBehaviour")[0];
    if (!info) return new Map();
    const tree = bundle.readTypetree(info);
    const out = new Map();
    for (let i = 0; i < (tree.m_Keys ?? []).length; i++)
      out.set(tree.m_Keys[i], tree.m_Values[i]?.m_Dependencies ?? []);
    return out;
  } catch (e) {
    console.warn(`[manifest] 依赖表解析失败（${e.message}），散件闭包退化`, e);
    return new Map();
  }
}

/**
 * 初始化设备清单：探测游戏目录 + 列 bundle + 索引一次读全（CRC 对账信号 +
 * live2d/spinepainting 名单段 + 静态立绘索引 + 依赖表），经目录同步层决议目录来源并
 * 填充 CATALOG.entries（state: cached/remote）。对账不一致（首启/换机/游戏更新过）时
 * 重排目录：首启阻塞蒙版（regenCatalog 内部走 catalogStatus），更新走后台重排不阻塞挂载。
 * 失败时 entries 为空（侧栏空渲染）。
 */
export async function initManifest() {
  if (!Capacitor.isNativePlatform()) return;
  const root = await findGameRoot();
  if (!root) {
    // 离线回退模式（未启动 Shizuku / 无 Wi-Fi / 关闭开发者选项）：读取本地保存的目录与已缓存皮肤，
    // 让之前提取缓存过的皮肤无需 Shizuku 也能离线畅玩
    offlineMode = true;
    deviceCtx = null;
    const [savedCatalog, cachedSkins] = await Promise.all([
      idbGet("catalogJson").catch(() => null),
      fileStore.listCachedSkins().catch(() => []),
    ]);
    const cachedIds = new Set(
      cachedSkins.filter((s) => !s.isChangeSkin).map((s) => s.id),
    );
    MODELS.splice(0, MODELS.length);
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
    console.info(
      `[manifest] 离线模式（未连接 Shizuku）：本地已缓存 ${cachedIds.size} 套皮肤，目录 ${CATALOG.entries.length} 条`,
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
  // 依赖表（散件闭包源）：目录重排的 parts 字段与提取编排共用；失败退化空表
  const depManifest = await readDependencyManifest(root.root);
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
  deviceCtx = { gameRoot: root.root, bundles, spineIndex, paintingSizes, faceSizes, bgSizes, depManifest };
  const indexCtx = { paintingSizes, bgSizes, depManifest };

  if (deviceIndex) {
    const { catalog, needsRegen } = await resolveCatalog(deviceIndex);
    applyCatalog(catalog, bundles, indexCtx);
    console.info(
      `[manifest] 设备 bundle ${bundles.size} 个（spine 名单 ${spineIndex.size}，painting 索引 ${paintingSizes.size}），目录 ${CATALOG.entries.length} 条（版本 ${CATALOG.version || "未知"}）`,
    );
    // 后台重排：重排完成把新目录重灌 CATALOG（MODELS 就绪条目保留，state 重算）
    if (needsRegen) {
      regenCatalog(deviceIndex).then((next) => {
        if (next) applyCatalog(next, bundles, indexCtx, false);
      });
    }
  } else {
    applyCatalog(null, bundles, indexCtx);
    console.info(
      `[manifest] 设备 bundle ${bundles.size} 个，目录不可用（无对账信号，侧栏空）`,
    );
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
