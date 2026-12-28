// 解锁动画烘焙编排（originsource/cpk/unlock_<skin_id>.cpk -> <painting>.video.mp4）：
// 解密（extract/cpk.js）+ ffmpeg-static 转码（MPEG-2 裸流 -> H.264 MP4，浏览器原生
// <video> 播放）。档案页 profile.json 带 unlock 词条的皮肤才需要；cpk 缺盘时尝试
// adb 拉取，全程失败只警告——前端契约是缺文件 = 按钮照常出、点击 no-op。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import ffmpegPath from "ffmpeg-static";
import { ADB_PATH } from "../adb/connect.js";
import { decryptUnlockCpk } from "./cpk.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * 烘焙皮肤目录的解锁视频。
 * @param {object} opts
 * @param {string} opts.outDir 皮肤产物目录（models/<角色>/<皮肤id>/）
 * @param {string} opts.modelId 皮肤 id（bundle 名，如 wuerlixi）
 * @param {string} opts.painting 档案词条 painting 名（profile.json 的 painting 字段）
 * @param {number} opts.skinId 数值皮肤 id（unlock_<skinId>.cpk 的 id）
 * @param {string} [opts.bundleDir] cpk 缓存目录（默认 .tmp/bundles/）
 * @param {string} [opts.keyString] 解密 key 串（默认内置 CriMgr 常量）
 * @param {boolean} [opts.force] mp4 已在盘也重烘
 * @param {string} [opts.tmpDir] 中间产物目录（默认 .tmp/）
 * @returns {boolean} 是否产出/已在盘
 */
export function ensureUnlockVideo({
  outDir,
  modelId,
  painting,
  skinId,
  bundleDir = resolve(ROOT, ".tmp", "bundles"),
  keyString,
  force = false,
  tmpDir = resolve(ROOT, ".tmp"),
}) {
  const outPath = join(outDir, `${painting}.video.mp4`);
  if (!force && existsSync(outPath)) return true;

  const cpkPath = join(bundleDir, `unlock_${skinId}.cpk`);
  if (!existsSync(cpkPath) && adbDeviceOnline()) {
    // cpk 不在缓存且设备在线：设备直拉（originsource/cpk/ 不在 hashes 索引，无大小对账，缺失即拉）
    console.log(`cpk 不在盘，尝试设备拉取: unlock_${skinId}.cpk`);
    const child = spawnSync(
      process.execPath,
      [resolve(ROOT, "scripts", "pull_bundles.js"), "--cpk", `unlock_${skinId}.cpk`],
      { stdio: "inherit" },
    );
    if (child.status !== 0 || !existsSync(cpkPath))
      console.log("[warn] 设备拉取未成功（设备不在线或无此文件）");
  }
  if (!existsSync(cpkPath)) {
    console.log(`[warn] unlock_${skinId}.cpk 不在盘，跳过解锁视频（词条点击将无演出）`);
    return false;
  }

  const es = decryptUnlockCpk(readFileSync(cpkPath), keyString);
  // ES 走临时文件给 ffmpeg（子进程 stdin 传大缓冲易碎，落 .tmp 用完即删）
  mkdirSync(tmpDir, { recursive: true });
  const work = mkdtempSync(join(tmpDir, "unlock-es-"));
  const esPath = join(work, `${modelId}.m1v`);
  writeFileSync(esPath, es);
  try {
    const child = spawnSync(ffmpegPath, [
      "-y", "-hide_banner", "-loglevel", "error",
      "-i", esPath,
      "-c:v", "libx264", "-crf", "18", "-preset", "fast",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      outPath,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    if (child.status !== 0) {
      console.error(`[warn] ffmpeg 转码失败 (${modelId}): ${child.stderr?.toString().trim()}`);
      return false;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`  解锁视频: ${painting}.video.mp4 (${(es.length / 1e6).toFixed(1)} MB 裸流)`);
  return true;
}

// 设备快探（adb devices 毫秒级返回）：无设备时跳过拉取，避免 adb 端口全扫描把提取拖死
function adbDeviceOnline() {
  if (!existsSync(ADB_PATH)) return false;
  const probe = spawnSync(ADB_PATH, ["devices"], { encoding: "utf8" });
  if (probe.status !== 0) return false;
  return probe.stdout
    .split("\n")
    .slice(1)
    .some((line) => line.trim() !== "" && !line.startsWith("List"));
}
