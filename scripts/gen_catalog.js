// 皮肤目录生成：ship_skin_template 与 hashes-live2d.csv（L2D）+ hashes.csv 的
// spinepainting/ 名单（Ani）取交集 -> public/catalog.json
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
//     node scripts/pull_bundles.js --index     # .tmp/hashes-live2d.csv、.tmp/version-live2d.txt、.tmp/hashes.csv
//
// 过滤判据是 painting 与设备侧 bundle 索引精确全等（skin_type 语义混杂不承担判别）；
// Ani 判据 = hashes.csv 的 spinepainting/ 名单（与 live2d 索引天然不相交）。
// 游戏版本更新后通常经 scripts/update.js（npm run update）一键重跑全链路；单独重排目录时直接跑本脚本。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import {
  buildCatalog,
  campsFromSharecfg,
  parseSpinePaintings,
  readBundleNames,
  readNameCodes,
  templatesFromSharecfg,
} from "./catalog_core.js";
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

function main() {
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
  try {
    templates = templatesFromSharecfg(
      decodeSharecfg(readFileSync(BUNDLE_TEMPLATE_PATH)),
    );
    camps = existsSync(BUNDLE_STATISTICS_PATH)
      ? campsFromSharecfg(decodeSharecfg(readFileSync(BUNDLE_STATISTICS_PATH)))
      : new Map();
    console.log(
      `数据源: 设备直解（模板 ${templates.length} 条，阵营 ${camps.size} 组）`,
    );
    if (!existsSync(BUNDLE_STATISTICS_PATH))
      console.warn(
        `警告: 缺 ${BUNDLE_STATISTICS_PATH}，阵营字段本轮不落（跑 pull_bundles.js --index 补齐）`,
      );
  } catch (err) {
    die(
      `设备 bundle 解码失败（${err.message}），重跑 pull_bundles.js --index 后重试`,
    );
  }
  const version = existsSync(VERSION_PATH)
    ? readFileSync(VERSION_PATH, "utf8").trim()
    : undefined;
  const catalog = buildCatalog(
    templates,
    readBundleNames(readFileSync(HASHES_PATH, "utf8")),
    version,
    readNameCodes(deviceTexts?.nameCode ?? null),
    camps,
    readSpinePaintings(HASHES_ALL_PATH),
  );
  writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  console.log(
    `目录 ${catalog.entries.length} 条（版本 ${version ?? "未知"}）-> ${CATALOG_PATH}`,
  );
}

main();
