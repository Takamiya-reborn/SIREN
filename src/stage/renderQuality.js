/**
 * 移动端 ASTC 上传路径专用档位桥：档位权威在 stageQuality.js（四档，设置面板滑条），
 * 本模块只把档位键映射为移动端 ASTC 纹理上传路径的预置（压缩直通 vs GPU 解码预乘 RGBA8）。
 * 桌面无 ASTC 分层，不消费本模块（与 stageQuality.js 的合流归一是移动端特化待办）。
 */
import { getQuality } from "./stageQuality.js";

// 档位 → ASTC 上传预置：standard 压缩直通（省内存）；high 及以上 GPU 解码为预乘 RGBA8
// 并生成完整 mipmap（两条上传路径切换须重建舞台，见 Stage.vue 切档 watch 的 remount 分支）
const ASTC_PRESETS = {
  standard: {
    key: "standard",
    astcDecodeToRgba: false,
    preferMipmap: false,
    anisotropicLevel: 0,
  },
  high: {
    key: "high",
    astcDecodeToRgba: true,
    preferMipmap: true,
    anisotropicLevel: 8,
  },
  ultra: {
    key: "ultra",
    astcDecodeToRgba: true,
    preferMipmap: true,
    anisotropicLevel: 16,
  },
  extreme: {
    key: "extreme",
    astcDecodeToRgba: true,
    preferMipmap: true,
    anisotropicLevel: 16,
  },
};

/** 当前档位（转发 stageQuality 的权威值；移动端上传路径按此分流） */
export const getRenderQuality = () => getQuality();

/** 档位 → ASTC 上传预置；未知档位回退当前档 */
export function getQualityPreset(quality) {
  return ASTC_PRESETS[quality in ASTC_PRESETS ? quality : getQuality()];
}

// 平台级缓存重置钩子（由移动端 platform.js 注册，共享层不反向依赖 mobile/）：
// 跨上传模式重建舞台时清空 ASTC 纹理缓存
const resetHooks = new Set();

export function registerQualityResetHook(fn) {
  resetHooks.add(fn);
  return () => resetHooks.delete(fn);
}

export function runQualityResetHooks() {
  for (const fn of resetHooks) fn();
}
