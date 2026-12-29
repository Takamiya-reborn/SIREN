/**
 * 舞台渲染画质档位（桌面 / 移动共用）：
 *   - low   流畅（默认，低内存占用）：移动端 ASTC 压缩直通 + 修复块内倒置、遮罩 256（桌面 512）
 *   - high  高清：移动端 GPU 将 ASTC 解码为预乘 RGBA8 并生成完整 mipmap、各向异性 2x（桌面 8x）、遮罩 512（桌面 1024）
 *   - ultra 超清：高清全部特性 + 轻度超采样渲染（受 GPU 帧缓冲上限封顶）、各向异性 4x（桌面 16x）、遮罩 1024（桌面 2048）
 */

export const QUALITY_STORAGE_KEY = "l2d.renderQuality";
export const QUALITY_ORDER = ["low", "high", "ultra"];
export const DEFAULT_QUALITY = "low";

export const QUALITY_LABELS = {
  low: "流畅",
  high: "高清",
  ultra: "超清",
};

const BASE_PRESETS = {
  low: {
    key: "low",
    label: QUALITY_LABELS.low,
    resolutionScaleDesktop: 1,
    resolutionScaleMobile: 1,
    maxResolutionDesktop: 3,
    maxResolutionMobile: 2.5,
    clippingMaskSizeDesktop: 512,
    clippingMaskSizeMobile: 256,
    anisotropicLevelDesktop: 0,
    anisotropicLevelMobile: 0,
    astcDecodeToRgba: false,
    preferMipmap: false,
  },
  high: {
    key: "high",
    label: QUALITY_LABELS.high,
    resolutionScaleDesktop: 1,
    resolutionScaleMobile: 1,
    maxResolutionDesktop: 4,
    maxResolutionMobile: 3,
    clippingMaskSizeDesktop: 1024,
    clippingMaskSizeMobile: 512,
    anisotropicLevelDesktop: 8,
    anisotropicLevelMobile: 2,
    astcDecodeToRgba: true,
    preferMipmap: true,
  },
  ultra: {
    key: "ultra",
    label: QUALITY_LABELS.ultra,
    resolutionScaleDesktop: 1.5,
    resolutionScaleMobile: 1.15,
    maxResolutionDesktop: 4.5,
    maxResolutionMobile: 3.25,
    clippingMaskSizeDesktop: 2048,
    clippingMaskSizeMobile: 1024,
    anisotropicLevelDesktop: 16,
    anisotropicLevelMobile: 4,
    astcDecodeToRgba: true,
    preferMipmap: true,
  },
};

export function normalizeQuality(value) {
  return value in BASE_PRESETS ? value : DEFAULT_QUALITY;
}

export function nextQuality(current) {
  const idx = QUALITY_ORDER.indexOf(normalizeQuality(current));
  return QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length];
}

export function getQualityPreset(quality, { isMobile = false } = {}) {
  const base = BASE_PRESETS[normalizeQuality(quality)];
  return {
    key: base.key,
    label: base.label,
    resolutionScale: isMobile
      ? base.resolutionScaleMobile
      : base.resolutionScaleDesktop,
    maxResolution: isMobile
      ? base.maxResolutionMobile
      : base.maxResolutionDesktop,
    clippingMaskSize: isMobile
      ? base.clippingMaskSizeMobile
      : base.clippingMaskSizeDesktop,
    anisotropicLevel: isMobile
      ? base.anisotropicLevelMobile
      : base.anisotropicLevelDesktop,
    astcDecodeToRgba: base.astcDecodeToRgba,
    preferMipmap: base.preferMipmap,
  };
}

/** 计算渲染器分辨率倍率：按档位缩放并受 GPU 最大帧缓冲边长上限钳制，防高分屏超采样黑屏 */
export function computeEffectiveResolution({
  dpr = 1,
  width = 0,
  height = 0,
  quality = DEFAULT_QUALITY,
  isMobile = false,
  maxRenderbufferSize = 4096,
} = {}) {
  const preset = getQualityPreset(quality, { isMobile });
  let res = Math.min((dpr > 0 ? dpr : 1) * preset.resolutionScale, preset.maxResolution);
  const maxDim = Math.max(width, height);
  if (maxDim > 0 && maxRenderbufferSize > 0) {
    res = Math.min(res, Math.max(1, maxRenderbufferSize / maxDim));
  }
  return Math.max(1, Math.floor(res * 100) / 100);
}

/** 遮罩离屏缓冲边长：按 GPU MAX_TEXTURE_SIZE 向下取 2 的幂（最小 256） */
export function resolveClippingMaskSize(quality, maxTextureSize = 4096, { isMobile = false } = {}) {
  const limit = Math.min(
    getQualityPreset(quality, { isMobile }).clippingMaskSize,
    Math.max(256, maxTextureSize),
  );
  let pow2 = 256;
  while (pow2 * 2 <= limit) pow2 *= 2;
  return pow2;
}

/**
 * 提升 Cubism 遮罩离屏缓冲分辨率（库默认 256×256）。
 * setClippingMaskBufferSize 会重建 _clippingManager，若 renderer.gl 已就位须补调 setGL。
 */
export function applyClippingMaskSize(internalModel, size) {
  const renderer = internalModel?.renderer;
  if (!renderer?.getModel?.()?.isUsingMasking?.()) return false;
  if (renderer.getClippingMaskBufferSize() === size) return true;
  renderer.setClippingMaskBufferSize(size);
  if (renderer.gl) renderer._clippingManager.setGL(renderer.gl);
  return true;
}

/** 给非直通压缩的 BaseTexture 应用各向异性过滤与 mipmap 策略 */
export function applyTextureQuality(baseTexture, quality, { isMobile = false, mipmapModes = null } = {}) {
  if (!baseTexture || baseTexture.resource?.isAstcDirect) return;
  const preset = getQualityPreset(quality, { isMobile });
  let changed = false;
  if (baseTexture.anisotropicLevel !== preset.anisotropicLevel) {
    baseTexture.anisotropicLevel = preset.anisotropicLevel;
    changed = true;
  }
  if (mipmapModes && baseTexture.mipmap !== mipmapModes.OFF) {
    const wantMipmap = preset.preferMipmap ? mipmapModes.ON : mipmapModes.POW2;
    if (baseTexture.mipmap !== wantMipmap) {
      baseTexture.mipmap = wantMipmap;
      changed = true;
    }
  }
  if (changed) baseTexture.update();
}

let currentQuality = (() => {
  try {
    return normalizeQuality(globalThis.localStorage?.getItem(QUALITY_STORAGE_KEY));
  } catch {
    return DEFAULT_QUALITY;
  }
})();

export const getRenderQuality = () => currentQuality;

export function setRenderQuality(quality) {
  currentQuality = normalizeQuality(quality);
  try {
    globalThis.localStorage?.setItem(QUALITY_STORAGE_KEY, currentQuality);
  } catch {}
  return currentQuality;
}

// 平台级缓存重置钩子（由移动端 platform.js 注册，共享层不反向依赖 mobile/）
const resetHooks = new Set();

export function registerQualityResetHook(fn) {
  resetHooks.add(fn);
  return () => resetHooks.delete(fn);
}

export function runQualityResetHooks() {
  for (const fn of resetHooks) fn();
}
