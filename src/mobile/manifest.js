// 清单三态（App 内）：设备 bundle 列表（Shizuku 桥）+ 目录来源决议（src/mobile/catalog.js：
// IDB 生成产物 -> 随包 catalog.json 基线 -> 更新对账后台重排）-> 填充 src/catalog.js 的
// 同一组 reactive 结构，侧栏零改动。三态映射对齐桌面语义：
//   ready  = 产物就绪（缓存水合/本会话已提取）-> 进 MODELS，侧栏转绿可加载
//   cached = 设备有 bundle 未提取 -> 点击触发提取（M5 接线）
//   remote = 设备无资源 -> 不可用
// _hx 和谐变体沿用管线约定：设备侧整层剔除。

import { Capacitor } from "@capacitor/core";
import { CATALOG, MODELS } from "../catalog.js";
import { parseLive2dNames, parseSpinePaintings, readBundleNames } from "../../scripts/catalog_core.js";
import { resolveCatalog, regenCatalog } from "./catalog.js";
import { findGameRoot, listDir, readGameIndex, readIndexText, readText } from "./shizuku.js";


/** 设备侧资源上下文（提取编排消费）：{ gameRoot, bundles: Map<名, {size, dir}>, spineIndex: Map } */
let deviceCtx = null;

export function getDeviceContext() {
  return deviceCtx;
}

/** 目录对象落 CATALOG：state 按设备 bundle 现状合并。首灌清空 MODELS 重填（就绪
 * 条目由 markReady 注入）；重排重灌传 resetReady=false——期间用户可能已拉取皮肤，
 * markReady 登记的就绪条目不得被清掉 */
function applyCatalog(catalog, bundles, resetReady = true) {
  CATALOG.version = catalog?.version ?? "";
  if (resetReady) MODELS.splice(0, MODELS.length);
  CATALOG.entries = (catalog?.entries ?? []).map((e) => ({
    ...e,
    state: bundles.has(e.painting) ? "cached" : "remote",
  }));
}

/** 随包 catalog.json（vite build 把 public/ 拷进 web assets，origin 根可取） */
async function fetchBundledCatalog() {
  return fetch("catalog.json")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
}

/**
 * 初始化设备清单：探测游戏目录 + 列 bundle + hashes.csv 一次读全（CRC 对账信号 +
 * live2d/spinepainting 名单段），经目录同步层决议目录来源并填充 CATALOG.entries
 * （state: cached/remote）。对账不一致（游戏更新过）时后台重排目录，不阻塞挂载。
 * 失败时 entries 为空（侧栏空渲染）。
 */
export async function initManifest() {
  if (!Capacitor.isNativePlatform()) return;
  const root = await findGameRoot();
  if (!root) {
    console.warn("[manifest] 游戏目录不可达（未装游戏 / Shizuku 未授权 / ROM 收紧）");
    return;
  }
  // 设备侧 bundle 双目录：L2D 在 AssetBundles/live2d/、spine 在 AssetBundles/spinepainting/
  //（含 <painting>_res 依赖对）。bundles: Map<名字, {size, dir}>，提取编排按 dir 拼路径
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
  // hashes.csv 数 MB 级，一次读全：CRC 对账 + spine 名单。L2D 名单走
  // hashes-live2d.csv（与桌面 pull_bundles --index 同款类别索引；实测 0.0.1620 设备的
  // hashes.csv 总索引不含 live2d/ 段），文件缺失再兜底解析总索引的 live2d/ 行
  let deviceIndex = null;
  let spineIndex = new Map();
  try {
    const { text, crc32, spineIndex: names } = await readGameIndex(root.root);
    spineIndex = names;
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
  // 版本串（Live2D 资源版本，桌面管线同款 version-live2d.txt）；缺失按未知处理
  if (deviceIndex) {
    try {
      deviceIndex.version = (await readText(`${root.root}/version-live2d.txt`)).trim();
    } catch {
      deviceIndex.version = "";
    }
  }
  deviceCtx = { gameRoot: root.root, bundles, spineIndex };

  const bundled = await fetchBundledCatalog();
  if (deviceIndex) {
    const { catalog, needsRegen } = await resolveCatalog(deviceIndex, bundled);
    applyCatalog(catalog, bundles);
    console.info(
      `[manifest] 设备 bundle ${bundles.size} 个（spine 名单 ${spineIndex.size}），目录 ${CATALOG.entries.length} 条（版本 ${CATALOG.version || "未知"}）`,
    );
    // 后台重排：重排完成把新目录重灌 CATALOG（MODELS 就绪条目保留，state 重算）
    if (needsRegen) {
      regenCatalog(deviceIndex).then((next) => {
        if (next) applyCatalog(next, bundles, false);
      });
    }
  } else {
    applyCatalog(bundled, bundles);
    console.info(
      `[manifest] 设备 bundle ${bundles.size} 个，目录 ${CATALOG.entries.length} 条（无对账信号，沿用随包/既有目录）`,
    );
  }
}

/** 产物就绪登记：提取/水合完成后把条目转入 MODELS（侧栏转绿可加载） */
export function markReady(id, name, url) {
  const i = MODELS.findIndex((m) => m.id === id);
  if (i >= 0) MODELS.splice(i, 1, { id, name, url });
  else MODELS.push({ id, name, url });
}
