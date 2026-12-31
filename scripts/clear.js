// 缓存清理：游戏大版本更新后设备侧资源全量重导出/换格式，本地缓存的 bundle 与设备
// 索引按旧版本对账失效（混版本对会毒化烘焙——实测 aluomangshi_2 主包新 + _res 旧包，
// parseSkel 头部即炸），一条命令清空缓存重来。
//
// 用法:
//     node scripts/clear.js            # 清 bundle 缓存 + 设备索引 + 烘焙产物 models/
//     node scripts/clear.js --yes      # 免确认
//
// 说明:
//     - models/ 默认进清理范围：大版本更新重导出后存量烘焙产物整体过期（残留旧产物会被
//       新结构资源毒化），清掉重提；删除时保留 .gitkeep。清掉后需设备在线重拉 + 逐皮肤重烘焙。
//     - 只清管线自己管理的路径（.tmp/bundles、设备索引 csv/txt、models/），
//       .tmp/ 下的手工排查文件（探针脚本、apk、截图、spine-decomp 等）一律不碰。
//     - 清空设备索引后，下次 pull_bundles 会自动重拉索引。

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import readline from "node:readline/promises";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = resolve(ROOT, ".tmp");
const MODEL_ROOT = resolve(ROOT, "models");

// pull_bundles.js INDEX_FILES 同源：设备侧索引三件套
const INDEX_FILES = ["hashes.csv", "hashes-live2d.csv", "version-live2d.txt"];

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

// 解析 CLI 参数（最小实现，只收本脚本认识的开关）
function parseArgs(argv) {
  const args = { yes: false };
  for (const a of argv) {
    if (a === "--yes") args.yes = true;
    else die(`未知参数: ${a}`);
  }
  return args;
}

// 递归求字节数（不存在返回 0）
function sizeOf(path) {
  try {
    const st = statSync(path);
    if (!st.isDirectory()) return st.size;
    let total = 0;
    for (const name of readdirSync(path)) total += sizeOf(join(path, name));
    return total;
  } catch {
    return 0;
  }
}

// 清理目标清单：bundle 缓存 + 设备索引 + 缩略图缓存 + 烘焙产物
function collectTargets() {
  return [
    { label: "bundle 缓存", path: join(TMP, "bundles") },
    // 侧栏 dock 卡解码产物仓库（/api/thumb，public/thumbs.sqlite 单文件）：设备重导后图标会变，随 bundle 一并作废
    { label: "缩略图缓存", path: join(ROOT, "public", "thumbs.sqlite") },
    // 兼容旧版逐 PNG 目录（thumbStore 首开时已迁移回收，残留时一并清）
    { label: "缩略图旧目录", path: join(TMP, "thumbs") },
    // APK dock 卡清单（.tmp/apk-icon-index.json 按 APK 路径缓存，重装即失效，可清）
    { label: "APK dock 卡清单", path: join(TMP, "apk-icon-index.json") },
    ...INDEX_FILES.map((f) => ({
      label: "设备索引",
      path: join(TMP, f),
    })),
    { label: "烘焙产物", path: MODEL_ROOT, keepGitkeep: true },
  ];
}

// 删除单个目标；keepGitkeep 用于 models/（保留仓库哨兵文件）
function removeTarget(target) {
  if (target.keepGitkeep) {
    for (const name of readdirSync(target.path)) {
      if (name === ".gitkeep") continue;
      rmSync(join(target.path, name), { recursive: true, force: true });
    }
    return;
  }
  rmSync(target.path, { recursive: true, force: true });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targets = collectTargets().map((t) => ({
    ...t,
    size: sizeOf(t.path),
    exists: existsSync(t.path),
  }));
  const stale = targets.filter((t) => t.exists);
  if (!stale.length) {
    console.log("无缓存可清（目标均不存在）。");
    return;
  }

  console.log("将删除以下缓存：\n");
  for (const t of stale) {
    const mb = t.size / 1e6;
    console.log(
      `  [${t.label}] ${t.path.replace(ROOT + "\\", "")}（${mb >= 1 ? mb.toFixed(1) + " MB" : Math.round(t.size) + " B"}）`,
    );
  }
  const total = stale.reduce((s, t) => s + t.size, 0);
  console.log(`\n合计 ${(total / 1e6).toFixed(1)} MB`);

  if (!args.yes) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = (await rl.question("确认删除? [y/N] ")).trim().toLowerCase();
    rl.close();
    if (answer !== "y") die("已取消");
  }

  for (const t of stale) {
    removeTarget(t);
    console.log(`已删除 [${t.label}] ${t.path}`);
  }
  console.log(
    "\n完成。后续：设备在线跑 pull_bundles（自动重拉索引），数据表随 --index 重拉。",
  );
}

main();
