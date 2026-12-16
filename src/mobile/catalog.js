// 目录同步层（App 内）：随包 catalog.json 是构建期基线，游戏更新后设备侧
// hashes.csv 随 bundle 名单增删而变。以 hashes.csv 的 CRC32 + version-live2d.txt
// 版本串对账 IndexedDB 里上次生成目录的元数据，不一致即后台重排——网络优先拉
// Lua 三表走 buildCatalog 纯函数（scripts/catalog_core.js）按设备名单重建，产物
// 进 IDB，下次启动直接复用。重排失败保留现有目录不动，下次启动重试。

import { reactive } from "vue";
import {
  buildCatalog,
  readCamps,
  readNameCodes,
} from "../../scripts/catalog_core.js";
import { idbGet, idbPut, loadCatalogLua } from "./lua.js";

const CATALOG_KEY = "catalogJson";
const META_KEY = "catalogMeta";

/** 目录重排状态（App.vue 居中蒙版）：active 时全屏阻断操作，failed 时蒙版给出
 * 「仍要继续」出口（保留旧目录可用，不把离线用户锁死在启动屏） */
export const catalogStatus = reactive({ active: false, msg: "", failed: false });

// 对账元数据一致：CRC 覆盖 bundle 名单增删（新皮肤/热更重组），版本串覆盖
// version-live2d.txt 单独变更，两者任一不同即视为游戏更新过
const metaMatches = (meta, index) =>
  !!meta &&
  meta.crc32 === index.crc32 &&
  (meta.version ?? "") === (index.version ?? "");

/**
 * 目录来源决议。bundled 是随包 catalog.json 对象（IDB 无生成产物时的基线）。
 * 返回 { catalog, needsRegen }：catalog 是本次启动落 CATALOG 的目录对象，
 * needsRegen = true 时调用方后台跑 regenCatalog（不阻塞）。
 */
export async function resolveCatalog(index, bundled) {
  const [catalog, meta] = await Promise.all([
    idbGet(CATALOG_KEY).catch(() => null),
    idbGet(META_KEY).catch(() => null),
  ]);
  if (catalog && metaMatches(meta, index)) {
    // APK 更新可能带了更新的随包基线（版本串不同于已生成目录）：基线与设备版本
    // 一致时直接升格为 IDB 产物（免去一次重排），否则仍用既有产物
    if (
      bundled?.version &&
      bundled.version !== catalog.version &&
      bundled.version === index.version
    ) {
      await idbPut(CATALOG_KEY, bundled).catch(() => {});
      await idbPut(META_KEY, { crc32: index.crc32, version: index.version }).catch(
        () => {},
      );
      return { catalog: bundled, needsRegen: false };
    }
    return { catalog, needsRegen: false };
  }
  // 无生成产物但随包基线版本与设备一致（新装/换机首启）：基线即最新，
  // 登记元数据免重排
  if (!catalog && (bundled?.version ?? "") === (index.version ?? "")) {
    await idbPut(META_KEY, {
      crc32: index.crc32,
      version: index.version,
    }).catch(() => {});
    return { catalog: bundled, needsRegen: false };
  }
  return { catalog: catalog ?? bundled, needsRegen: true };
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
    const catalog = buildCatalog(
      lua.shipSkinTemplate,
      index.live2dNames,
      index.version,
      lua.nameCode ? readNameCodes(lua.nameCode) : new Map(),
      lua.shipDataStatistics ? readCamps(lua.shipDataStatistics) : new Map(),
      index.spinePaintings,
    );
    await idbPut(CATALOG_KEY, catalog);
    await idbPut(META_KEY, {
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
