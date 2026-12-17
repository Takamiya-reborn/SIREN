// 目录一键更新：游戏版本更新后重跑整条目录链路 -> public/catalog.json。
//
// 用法:
//     node scripts/update.js
//
// 步骤:
//     1. pull_bundles.js --index    从设备刷新 hashes-live2d.csv / version-live2d.txt（需 adb 设备在线）
//     2. gen_catalog.js             重排 public/catalog.json
//     3. 与旧目录 diff，打印版本变化与新增/移除的皮肤
//
// 任一步骤失败即中止并给出对应补救提示；成功后目录立即可供前端展示与按 id 拉取。

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

// 解析 CLI 参数（最小实现，只收本脚本认识的开关）
function parseArgs(argv) {
  for (const a of argv) die(`未知参数: ${a}`);
}

// 依次执行子脚本；非零退出即中止，hint 是该步骤失败时的补救提示
function runStep(script, args, hint) {
  console.log(`\n== node scripts/${script} ${args.join(" ")}`.trimEnd());
  const r = spawnSync(
    process.execPath,
    [resolve(ROOT, "scripts", script), ...args],
    {
      stdio: "inherit",
      cwd: ROOT,
    },
  );
  if (r.status !== 0)
    die(
      `步骤失败: scripts/${script}（${r.status === null ? (r.error?.message ?? "未知错误") : `exit ${r.status}`}）\n${hint}`,
    );
}

// 读取旧目录供 diff；首次使用（文件不存在）返回 null
function readOldCatalog() {
  if (!existsSync(CATALOG_PATH)) return null;
  try {
    return JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
  } catch {
    die(`${CATALOG_PATH} 不是合法 JSON，先手工修复或删除后重跑`);
  }
}

// 按 painting 对齐新旧条目，返回 { added, removed }（均为条目数组）
function diffCatalog(oldCatalog, newCatalog) {
  const keyOf = (catalog) =>
    new Map(catalog.entries.map((e) => [e.painting, e]));
  const oldMap = oldCatalog ? keyOf(oldCatalog) : new Map();
  const newMap = keyOf(newCatalog);
  const added = [];
  const removed = [];
  for (const [painting, entry] of newMap)
    if (!oldMap.has(painting)) added.push(entry);
  for (const [painting, entry] of oldMap)
    if (!newMap.has(painting)) removed.push(entry);
  return { added, removed };
}

function main() {
  parseArgs(process.argv.slice(2));
  const oldCatalog = readOldCatalog();

  runStep(
    "pull_bundles.js",
    ["--index"],
    "启动模拟器或连接设备后再跑；也可先单独执行 node scripts/pull_bundles.js --index",
  );
  runStep(
    "gen_catalog.js",
    [],
    "确认 .tmp/hashes-live2d.csv 已就位；数据源为 .tmp/bundles/sharecfgdata",
  );

  const newCatalog = JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
  const { added, removed } = diffCatalog(oldCatalog, newCatalog);

  const oldVersion = oldCatalog?.version;
  const newVersion = newCatalog.version;
  if (oldVersion !== newVersion)
    console.log(`\n版本: ${oldVersion ?? "(无)"} -> ${newVersion ?? "(无)"}`);

  console.log(`\n新增 ${added.length} 项:`);
  for (const e of added) console.log(`  + ${e.name}（${e.painting}）`);
  if (!added.length) console.log("  （无）");

  if (removed.length) {
    console.log(`移除 ${removed.length} 项:`);
    for (const e of removed) console.log(`  - ${e.name}（${e.painting}）`);
  }

  console.log(
    `\n完成，目录 ${newCatalog.entries.length} 条 -> ${CATALOG_PATH}`,
  );
  if (added.length) {
    console.log(
      `新增皮肤按 id 拉取: node scripts/pull_bundles.js <skin_id>（bundle 名即 painting 列）`,
    );
  }
}

main();
