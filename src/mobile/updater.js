// 应用自更新（JS 侧）：GitHub Releases 检查 → SirenUpdate 插件原生下载 →
// Shizuku 静默安装（ShizukuFile.installUpdate，shell uid pm install -r），
// Shizuku 不可用时回退系统安装器（SirenUpdate.installSystem）。
// 版本比较用 versionCode（release.mjs 按 major*10000+minor*100+patch 递增）。
// 模块级单例状态供启动自动检查与设置面板手动入口共享。

import { reactive } from "vue";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { shizukuNative, shizukuStatus } from "./shizuku.js";
import { parseVersionCode, pickUpdateAsset, isNewer } from "./updateVersion.js";

const updateNative = registerPlugin("SirenUpdate");

const REPO = "Takamiya-reborn/SIREN";
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const CHECK_TIMEOUT = 10000;

// 版本解析与资产匹配的纯逻辑在 updateVersion.js（单测直测），此处 re-export 供 UI 层单点引用
export { parseVersionCode, pickUpdateAsset, isNewer };

export const updateState = reactive({
  status: "idle", // idle/checking/available/downloading/installing/done/none/error/need-permission
  localVersion: null,
  localCode: 0,
  remoteVersion: null,
  remoteCode: 0,
  downloadUrl: null,
  apkSize: 0,
  apkPath: null,
  percent: null,
  message: null,
});

let checking = false;
let updating = false;

async function fetchLocalVersion() {
  const { versionName, versionCode } = await updateNative.getVersion();
  updateState.localVersion = versionName;
  updateState.localCode = Number(versionCode);
  return Number(versionCode);
}

/** 查询 GitHub Releases latest 并对账版本；silent=true 用于启动自动检查（失败静默） */
export async function checkForUpdate({ silent = false } = {}) {
  if (checking || updating) return;
  checking = true;
  updateState.status = "checking";
  updateState.message = null;
  try {
    const localCode = await fetchLocalVersion();
    const res = await fetch(LATEST_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT),
    });
    if (!res.ok) throw new Error(`http-${res.status}`);
    const asset = pickUpdateAsset(await res.json());
    if (!asset || !isNewer(asset.versionCode, localCode)) {
      updateState.status = "none";
      return;
    }
    updateState.remoteVersion = asset.version;
    updateState.remoteCode = asset.versionCode;
    updateState.downloadUrl = asset.url;
    updateState.apkSize = asset.size;
    updateState.status = "available";
  } catch (err) {
    updateState.status = "error";
    updateState.message = String(err?.message || err);
    if (silent) {
      // 启动自动检查失败静默回落，不打扰首屏；面板行显示「已是最新」以外的中性态
      updateState.status = "idle";
    }
  } finally {
    checking = false;
  }
}

/** 安装已落盘的更新包：Shizuku 可用走静默 pm install（成功后进程被替换即等效重启），
 * 否则拉系统安装器（未授权未知来源时跳系统设置页，授权后经 need-permission 态重进） */
async function runInstall() {
  updateState.status = "installing";
  const path = updateState.apkPath;
  const shizuku = await shizukuStatus();
  if (shizuku.installed && shizuku.granted) {
    const { ok, output } = await shizukuNative.installUpdate({ path });
    if (ok) {
      updateState.status = "done";
    } else {
      updateState.status = "error";
      updateState.message = output;
    }
  } else {
    const { granted } = await updateNative.installSystem({ path });
    updateState.status = granted ? "system-install" : "need-permission";
  }
}

/** 下载并安装；need-permission 态（包已在盘）重入只走安装段 */
export async function startUpdate() {
  if (updating) return;
  if (updateState.status === "need-permission" && updateState.apkPath) {
    updating = true;
    updateState.message = null;
    try {
      await runInstall();
    } catch (err) {
      updateState.status = "error";
      updateState.message = String(err?.message || err);
    } finally {
      updating = false;
    }
    return;
  }
  if (updateState.status !== "available") return;
  updating = true;
  updateState.message = null;
  updateState.percent = 0;
  updateState.status = "downloading";
  const listener = await updateNative.addListener("progress", (data) => {
    updateState.percent = data.percent != null ? data.percent : null;
  });
  try {
    const { path } = await updateNative.download({
      url: updateState.downloadUrl,
      expectedSize: updateState.apkSize,
    });
    updateState.apkPath = path;
    updateState.percent = 100;
    await runInstall();
  } catch (err) {
    updateState.status = "error";
    updateState.message = String(err?.message || err);
  } finally {
    listener.remove();
    updating = false;
  }
}

/** 启动自动检查入口：App 宿主才跑，失败静默（main.js fire-and-forget 调用） */
export function startupUpdateCheck() {
  if (!Capacitor.isNativePlatform()) return;
  checkForUpdate({ silent: true });
}
