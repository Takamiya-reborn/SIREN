// 目录同步层（App 内）：目录不随包（与桌面一致，设备侧生成）。游戏更新后设备侧
// hashes.csv 随 bundle 名单增删而变。以 hashes.csv 的 CRC32 + version-live2d.txt
// 版本串对账 IndexedDB 里上次生成目录的元数据，不一致即重排——网络优先拉
// Lua 三表走 buildCatalog 纯函数（scripts/catalog_core.js）按设备名单重建，产物
// 进 IDB，下次启动直接复用；随包 Lua 基线（public/lua/）兜底，离线也能重排。
// 重排失败保留现有目录不动，下次启动重试。

import { reactive } from "vue";
import {
  buildCatalog,
  readCamps,
  readCharacters,
  readDockGroups,
  readNameCodes,
  readTypes,
} from "../../scripts/catalog_core.js";
import { readAllSkinTemplates } from "../../scripts/lua/lua.js";
import { idbGet, idbPut, loadCatalogLua } from "./lua.js";

const CATALOG_KEY = "catalogJson";
const META_KEY = "catalogMeta";
// 目录形态版本：buildCatalog 入参形态变更（落 img/static/bgBundle/character/type/shop_id 等新字段）
// 时递增，对账不一致即重排——否则游戏未更新（CRC/版本串不变）时旧形态目录会被一直复用
const CATALOG_SHAPE = 4;

/** 目录重排状态（App.vue 居中蒙版）：active 时全屏阻断操作，failed 时蒙版给出
 * 「仍要继续」出口（保留旧目录可用，不把离线用户锁死在启动屏） */
export const catalogStatus = reactive({ active: false, msg: "", failed: false });

// 对账元数据一致：CRC 覆盖 bundle 名单增删（新皮肤/热更重组），版本串覆盖
// version-live2d.txt 单独变更，两者任一不同即视为游戏更新过
const metaMatches = (meta, index) =>
  !!meta &&
  (meta.shape ?? 1) === CATALOG_SHAPE &&
  meta.crc32 === index.crc32 &&
  (meta.version ?? "") === (index.version ?? "");

/**
 * 目录来源决议。返回 { catalog, needsRegen }：catalog 是 IDB 生成产物（无产物为
 * null，调用方按空目录先渲染、重排完成后重灌），needsRegen = true 时调用方跑
 * regenCatalog（首启/换机为阻塞蒙版，游戏更新为后台重排）。
 */
export async function resolveCatalog(index) {
  const [catalog, meta] = await Promise.all([
    idbGet(CATALOG_KEY).catch(() => null),
    idbGet(META_KEY).catch(() => null),
  ]);
  if (catalog && metaMatches(meta, index)) return { catalog, needsRegen: false };
  return { catalog, needsRegen: true };
}

/**
 * 重排（蒙版阻断）：按设备 bundle 名单重建目录并持久化。调用方在挂载前发起，
 * 蒙版从首帧就在，重排期间用户无法操作——目录重灌与侧栏状态切换发生在无交互
 * 窗口内，消除重排中途操作的一致性边界。成功短暂展示结果后放行；失败蒙版停驻
 * （failed=true 出「仍要继续」出口），返回 null（现有目录不动，元数据不写，下次启动重试）。
 */
export async function regenCatalog(index) {
  catalogStatus.active = true;
  catalogStatus.failed = false;
  catalogStatus.msg = "检测到游戏更新，正在重排皮肤目录…";
  try {
    const lua = await loadCatalogLua();
    if (!lua.shipSkinTemplate)
      throw new Error("皮肤模板表不可得（网络与缓存均失败）");
    // statistics 一次解码四用（与桌面管线同语义）：nationality 管阵营、name 管舰名、
    // type 管舰种、group 全集管 dock 判据；缺表时对应字段不落、判据旁路
    const statistics = lua.shipDataStatistics ?? null;
    const catalog = buildCatalog(
      readAllSkinTemplates(lua.shipSkinTemplate),
      index.live2dNames,
      index.version,
      lua.nameCode ? readNameCodes(lua.nameCode) : new Map(),
      statistics ? readCamps(statistics) : new Map(),
      index.spinePaintings,
      index.imagePaintings ?? new Set(),
      index.imageParts ?? new Map(),
      statistics ? readCharacters(statistics) : new Map(),
      statistics ? readDockGroups(statistics) : new Set(),
      statistics ? readTypes(statistics) : new Map(),
    );
    await idbPut(CATALOG_KEY, catalog);
    await idbPut(META_KEY, {
      shape: CATALOG_SHAPE,
      crc32: index.crc32,
      version: index.version,
      generatedAt: Date.now(),
    });
    catalogStatus.msg = `目录已重排：${catalog.entries.length} 条（版本 ${index.version || "未知"}）`;
    await new Promise((r) => setTimeout(r, 1500));
    catalogStatus.active = false;
    return catalog;
  } catch (e) {
    console.warn("[catalog] 重排失败，保留现有目录，可点「仍要继续」，下次启动重试", e);
    catalogStatus.failed = true;
    catalogStatus.msg = "目录重排失败（网络不可达？）——先用现有目录，下次启动自动重试";
    return null;
  }
}
