// 皮肤目录生成：ship_skin_template.lua 与 hashes-live2d.csv（L2D）+ hashes.csv 的
// spinepainting/ 名单（Ani）取交集 -> public/catalog.json
// （显示名 -> bundle 名映射，纯名字元数据，提交进仓库供前端目录列表使用）。
// 构建语义在 catalog_core.js（纯函数，App 内目录重排共用），本文件只做 fs 读取与落盘。
//
// 用法:
//     node scripts/gen_catalog.js
//
// 前置（缺文件时会提示）:
//     node scripts/pull_lua.js                 # .tmp/lua/CN/ 模板快照 + name_code.lua 代换表 + ship_data_statistics.lua 阵营表
//     node scripts/pull_bundles.js --index     # .tmp/hashes-live2d.csv、.tmp/version-live2d.txt、.tmp/hashes.csv
//
// 过滤判据是 painting 与设备侧 bundle 索引精确全等（skin_type 语义混杂不承担判别）；
// Ani 判据 = hashes.csv 的 spinepainting/ 名单（与 live2d 索引天然不相交）。
// 游戏版本更新后通常经 scripts/update.js（npm run update）一键重跑全链路；单独重排目录时直接跑本脚本。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

import {
  buildCatalog,
  parseSpinePaintings,
  readBundleNames,
  readCamps,
  readNameCodes,
} from "./catalog_core.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE_PATH = resolve(
  ROOT,
  ".tmp",
  "lua",
  "CN",
  "sharecfgdata",
  "ship_skin_template.lua",
);
const NAME_CODE_PATH = resolve(
  ROOT,
  ".tmp",
  "lua",
  "CN",
  "sharecfg",
  "name_code.lua",
);
const STATISTICS_PATH = resolve(
  ROOT,
  ".tmp",
  "lua",
  "CN",
  "sharecfgdata",
  "ship_data_statistics.lua",
);
const HASHES_PATH = resolve(ROOT, ".tmp", "hashes-live2d.csv");
const HASHES_ALL_PATH = resolve(ROOT, ".tmp", "hashes.csv");
const VERSION_PATH = resolve(ROOT, ".tmp", "version-live2d.txt");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

function main() {
  for (const [path, hint] of [
    [TEMPLATE_PATH, "node scripts/pull_lua.js"],
    [HASHES_PATH, "node scripts/pull_bundles.js --index"],
  ]) {
    if (!existsSync(path)) die(`缺少 ${path}，先跑 ${hint}`);
  }
  const version = existsSync(VERSION_PATH)
    ? readFileSync(VERSION_PATH, "utf8").trim()
    : undefined;
  const catalog = buildCatalog(
    readFileSync(TEMPLATE_PATH, "utf8"),
    readBundleNames(readFileSync(HASHES_PATH, "utf8")),
    version,
    existsSync(NAME_CODE_PATH)
      ? readNameCodes(readFileSync(NAME_CODE_PATH, "utf8"))
      : new Map(),
    existsSync(STATISTICS_PATH)
      ? readCamps(readFileSync(STATISTICS_PATH, "utf8"))
      : new Map(),
    parseSpinePaintings(readFileSync(HASHES_ALL_PATH, "utf8")),
  );
  writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  console.log(
    `目录 ${catalog.entries.length} 条（版本 ${version ?? "未知"}）-> ${CATALOG_PATH}`,
  );
}

// 允许单测 import buildCatalog 而不触发落盘
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
