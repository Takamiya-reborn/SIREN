// 皮肤目录生成：ship_skin_template 与 hashes-live2d.csv（L2D）+ hashes.csv 的
// spinepainting/ 名单（Ani）+ hashes-painting.csv 的 <名>_tex 名单（静态立绘）取交集 -> public/catalog.json
// （显示名 -> bundle 名映射，设备侧生成的本地产物，不入库；供前端目录列表与拉取白名单使用）。
// 构建语义在 catalog_core.js（纯函数，App 内目录重排共用），本文件只做 fs 读取与落盘。
//
// 用法:
//     node scripts/gen_catalog.js
//
// 模板/阵营数据源（设备直解）:
//     .tmp/bundles/sharecfgdata/ship_skin_template + ship_data_statistics
//         设备 sharecfgdata bundle 二进制（pull_bundles.js --index 随索引刷新拉回），
//         经 lua/sharecfg.js 直解
// name_code.lua 代换表来自 scripts64 luabuilds 缓存渲染（lua/sources.js loadDeviceLuaTexts），
// 缺脚本包时占位符保留原样。
//
// 其余前置:
//     node scripts/pull_bundles.js --index     # .tmp/hashes-live2d.csv、.tmp/version-live2d.txt、.tmp/hashes.csv、.tmp/hashes-painting.csv
//
// 过滤判据是 painting 与设备侧 bundle 索引精确全等（skin_type 语义混杂不承担判别）；
// dock 判据 = 模板 ship_group 在 ship_data_statistics 在册（游戏换装 UI 锚定 dock 船只展示，
// NPC 立绘/CG 用图/老版本遗留模板的 group 不在 statistics，整层剔除；同 painting 的 NPC twin
// 与真身撞名时优先在册条目）；Ani 判据 = hashes.csv 的 spinepainting/ 名单（与 live2d 索引天然不相交）；
// 静态立绘判据 = hashes-painting.csv 的 <painting>_tex 贴图 bundle（专用索引，hashes.csv 不含 painting/ 前缀），
// 且只收录皮肤模板在册的 painting——painting/ 索引混有大量非皮肤资源（记忆立绘/NPC/_n/_rw），不收敛会灌爆目录。
// 游戏版本更新后通常经 scripts/update.js（npm run update）一键重跑全链路；单独重排目录时直接跑本脚本。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

import {
  buildCatalog,
  campsFromSharecfg,
  charactersFromSharecfg,
  dockGroupsFromSharecfg,
  parseImagePaintings,
  parseSpinePaintings,
  readBundleNames,
  readNameCodes,
  templatesFromSharecfg,
  typesFromSharecfg,
} from "./catalog_core.js";
import { readDependenciesManifest } from "./pull_bundles.js";
import { loadDeviceLuaTexts } from "./lua/sources.js";
import { decodeSharecfg } from "./lua/sharecfg.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 设备 sharecfgdata bundle 缓存（pull_bundles.js --index 拉回，镜像设备目录布局）
const BUNDLE_TEMPLATE_PATH = resolve(
  ROOT,
  ".tmp",
  "bundles",
  "sharecfgdata",
  "ship_skin_template",
);
const BUNDLE_STATISTICS_PATH = resolve(
  ROOT,
  ".tmp",
  "bundles",
  "sharecfgdata",
  "ship_data_statistics",
);
const HASHES_PATH = resolve(ROOT, ".tmp", "hashes-live2d.csv");
const HASHES_ALL_PATH = resolve(ROOT, ".tmp", "hashes.csv");
const HASHES_PAINTING_PATH = resolve(ROOT, ".tmp", "hashes-painting.csv");
const VERSION_PATH = resolve(ROOT, ".tmp", "version-live2d.txt");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

function readSpinePaintings(path) {
  if (!existsSync(path)) return new Set();
  return parseSpinePaintings(readFileSync(path, "utf8"));
}

function readImagePaintings(path) {
  if (!existsSync(path)) return new Set();
  return parseImagePaintings(readFileSync(path, "utf8"));
}

// 立绘散件包清单（设备依赖表闭包）：painting -> painting/ 前缀依赖（剥前缀）；
// 依赖表缺失返回空 Map（条目 parts 回退 [<名>_tex]，单层皮肤等价）
async function imagePartsFromManifest() {
  const manifest = await readDependenciesManifest(resolve(ROOT, ".tmp"));
  const parts = new Map();
  for (const [key, deps] of manifest) {
    if (!key.startsWith("painting/")) continue;
    const list = deps
      .filter((d) => d.startsWith("painting/") && !d.includes("_hx"))
      .map((d) => d.slice(9));
    if (list.length) parts.set(key.slice(9), list);
  }
  return parts;
}

async function main() {
  if (!existsSync(HASHES_PATH))
    die(`缺少 ${HASHES_PATH}，先跑 node scripts/pull_bundles.js --index`);
  // name_code 设备直解文本（scripts64 luabuilds 缓存渲染；无脚本包时为 null）
  let deviceTexts = null;
  try {
    deviceTexts = loadDeviceLuaTexts(ROOT);
  } catch {}
  // 数据源：设备 sharecfgdata bundle 直解（两个 bundle 成对使用：模板管显示名、statistics 管阵营）
  if (!existsSync(BUNDLE_TEMPLATE_PATH))
    die(
      `缺少设备 bundle ${BUNDLE_TEMPLATE_PATH}，先跑 node scripts/pull_bundles.js --index`,
    );
  let templates;
  let camps;
  let characters;
  let dockGroups;
  let types;
  try {
    templates = templatesFromSharecfg(
      decodeSharecfg(readFileSync(BUNDLE_TEMPLATE_PATH)),
    );
    // statistics 一次解码四用：nationality 管阵营、name 管舰名（皮肤所属角色）、
    // type 管舰种、group 全集管 dock 可停靠判据（NPC/CG/遗留模板剔除）
    const statistics = existsSync(BUNDLE_STATISTICS_PATH)
      ? decodeSharecfg(readFileSync(BUNDLE_STATISTICS_PATH))
      : null;
    camps = statistics ? campsFromSharecfg(statistics) : new Map();
    characters = statistics ? charactersFromSharecfg(statistics) : new Map();
    dockGroups = statistics ? dockGroupsFromSharecfg(statistics) : new Set();
    types = statistics ? typesFromSharecfg(statistics) : new Map();
    console.log(
      `数据源: 设备直解（模板 ${templates.length} 条，阵营 ${camps.size} 组，舰名 ${characters.size} 组，舰种 ${types.size} 组，dock ${dockGroups.size} 组）`,
    );
    if (!existsSync(BUNDLE_STATISTICS_PATH))
      console.warn(
        `警告: 缺 ${BUNDLE_STATISTICS_PATH}，阵营/角色/舰种字段本轮不落（跑 pull_bundles.js --index 补齐）`,
      );
  } catch (err) {
    die(
      `设备 bundle 解码失败（${err.message}），重跑 pull_bundles.js --index 后重试`,
    );
  }
  const version = existsSync(VERSION_PATH)
    ? readFileSync(VERSION_PATH, "utf8").trim()
    : undefined;
  if (!existsSync(HASHES_PAINTING_PATH))
    console.warn(
      `警告: 缺 ${HASHES_PAINTING_PATH}，静态立绘条目本轮不落（跑 pull_bundles.js --index 补齐）`,
    );
  const catalog = buildCatalog(
    templates,
    readBundleNames(readFileSync(HASHES_PATH, "utf8")),
    version,
    readNameCodes(deviceTexts?.nameCode ?? null),
    camps,
    readSpinePaintings(HASHES_ALL_PATH),
    readImagePaintings(HASHES_PAINTING_PATH),
    await imagePartsFromManifest(),
    characters,
    dockGroups,
    types,
  );
  writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  console.log(
    `目录 ${catalog.entries.length} 条（版本 ${version ?? "未知"}）-> ${CATALOG_PATH}`,
  );
}

// 允许单测 import buildCatalog 而不触发落盘
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void main();
