/**
 * 舞台渲染画质档位（桌面 / 移动共用纯逻辑模块，无 DOM 硬依赖）：
 *   - low   流畅（默认，保持低内存占用）：移动端 ASTC 压缩直通 + 修复块内倒置、遮罩 512
 *   - high  高清：移动端 GPU 将 ASTC 解码为预乘 RGBA 并生成多级 mipmap、开启各向异性过滤、遮罩 1024
 *   - ultra 超清：高清全部特性 + 轻度超采样渲染倍率（受 GPU 帧缓冲上限封顶）+ 遮罩 2048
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
    clippingMaskSize: 512,
    anisotropicLevel: 0,
    astcDecodeToRgba: false,
    preferMipmap: false,
  },
  high: {
    key: "high",
    label: QUALITY_LABELS.high,
    resolutionScaleDesktop: 1,
    resolutionScaleMobile: 1,
    maxResolutionDesktop: 4,
    maxResolutionMobile: 3.5,
    clippingMaskSize: 1024,
    anisotropicLevel: 8,
    astcDecodeToRgba: true,
    preferMipmap: true,
  },
  ultra: {
    key: "ultra",
    label: QUALITY_LABELS.ultra,
    resolutionScaleDesktop: 1.5,
    resolutionScaleMobile: 1.25,
    maxResolutionDesktop: 4.5,
    maxResolutionMobile: 4,
    clippingMaskSize: 2048,
    anisotropicLevel: 16,
    astcDecodeToRgba: true,
    preferMipmap: true,
  },
};

export function normalizeQuality(value) {
  return value in BASE_PRESETS ? value : DEFAULT_QUALITY;
}

export function nextQuality(current) {
  const key = normalizeQuality(current);
  const idx = QUALITY_ORDER.indexOf(key);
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
    clippingMaskSize: base.clippingMaskSize,
    anisotropicLevel: base.anisotropicLevel,
    astcDecodeToRgba: base.astcDecodeToRgba,
    preferMipmap: base.preferMipmap,
  };
}

/**
 * 计算最终施加到 Pixi 渲染器的像素倍率：
 * 先按档位乘上分辨率系数并受档位上限封顶，再按视口宽高与 GPU 最大帧缓冲边长
 * 双向钳制，防止超采样在高分屏上超出 MAX_RENDERBUFFER_SIZE 导致黑屏或上下文丢失。
 */
export function computeEffectiveResolution({
  dpr = 1,
  width = 0,
  height = 0,
  quality = DEFAULT_QUALITY,
  isMobile = false,
  maxRenderbufferSize = 4096,
} = {}) {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const preset = getQualityPreset(quality, { isMobile });
  let res = Math.min(safeDpr * preset.resolutionScale, preset.maxResolution);
  const maxDim = Math.max(width || 0, height || 0);
  if (maxDim > 0 && maxRenderbufferSize > 0) {
    // 预留少量余量（向下取到 GPU 边长上限内），避免边界舍入触发越界
    const gpuCap = Math.max(1, (maxRenderbufferSize - 16) / maxDim);
    res = Math.min(res, gpuCap);
  }
  return Math.max(1, Math.round(res * 100) / 100);
}

/** 遮罩离屏缓冲边长：按 GPU MAX_TEXTURE_SIZE 安全封顶并保持 2 的幂（最小 256） */
export function resolveClippingMaskSize(quality, maxTextureSize = 4096) {
  const target = BASE_PRESETS[normalizeQuality(quality)].clippingMaskSize;
  const cap = Number.isFinite(maxTextureSize) && maxTextureSize >= 256
    ? maxTextureSize
    : 256;
  let size = Math.min(target, cap);
  let pow2 = 256;
  while (pow2 * 2 <= size) pow2 *= 2;
  return pow2;
}

/**
 * 提升 Cubism 遮罩离屏缓冲分辨率（库默认 256×256，在手机高分屏上眼部/服装遮罩边缘易呈阶梯锯齿）。
 * 兼容 startUp 前后两种时机：setClippingMaskBufferSize 会重建 _clippingManager，
 * 若 renderer.gl 已就位须补调 setGL，否则首次绘制因 manager.gl 为空崩溃。
 */
export function applyClippingMaskSize(internalModel, size) {
  const renderer = internalModel?.renderer;
  const model = renderer?.getModel?.();
  if (!renderer || !model?.isUsingMasking?.()) return false;
  if (!Number.isFinite(size) || size < 256) return false;
  if (renderer.getClippingMaskBufferSize?.() === size) return true;
  if (typeof renderer.setClippingMaskBufferSize !== "function") return false;
  renderer.setClippingMaskBufferSize(size);
  if (renderer.gl && renderer._clippingManager?.setGL) {
    renderer._clippingManager.setGL(renderer.gl);
  }
  return true;
}

/** 给已有 BaseTexture 应用当前画质档位的各向异性过滤与 mipmap 策略（不触碰压缩直通纹理） */
export function applyTextureQuality(baseTexture, quality, { isMobile = false, mipmapModes = null } = {}) {
  if (!baseTexture || baseTexture.destroyed) return;
  const preset = getQualityPreset(quality, { isMobile });
  // ASTC 压缩直通资源不能在 WebGL1/单级数据上生成 mipmap，跳过修改避免 not renderable
  if (baseTexture.resource?.isAstcDirect) return;
  let changed = false;
  if (baseTexture.anisotropicLevel !== preset.anisotropicLevel) {
    baseTexture.anisotropicLevel = preset.anisotropicLevel;
    changed = true;
  }
  if (mipmapModes) {
    const wantMipmap = preset.preferMipmap ? mipmapModes.ON : mipmapModes.POW2;
    if (baseTexture.mipmap !== wantMipmap && baseTexture.mipmap !== mipmapModes.OFF) {
      baseTexture.mipmap = wantMipmap;
      changed = true;
    }
  }
  if (changed && typeof baseTexture.update === "function") {
    baseTexture.update();
  }
}

// 进程内状态缓存 + localStorage 持久化（无 DOM/Node 单测环境下纯内存运行）
let currentQuality = readPersistedQuality();

function readPersistedQuality() {
  try {
    const raw = globalThis.localStorage?.getItem(QUALITY_STORAGE_KEY);
    if (raw != null) return normalizeQuality(raw);
  } catch {}
  return DEFAULT_QUALITY;
}

export function getRenderQuality() {
  return currentQuality;
}

export function setRenderQuality(quality) {
  const next = normalizeQuality(quality);
  currentQuality = next;
  try {
    globalThis.localStorage?.setItem(QUALITY_STORAGE_KEY, next);
  } catch {}
  return next;
}

// 平台级纹理缓存重置钩子（移动端 platform.js 注入 ASTC 纹理缓存清理，共享层不反向依赖 mobile/）
const resetHooks = new Set();

export function registerQualityResetHook(fn) {
  if (typeof fn === "function") resetHooks.add(fn);
  return () => resetHooks.delete(fn);
}

export function runQualityResetHooks() {
  for (const fn of resetHooks) {
    try {
      fn();
    } catch (e) {
      console.warn("[quality] 重置钩子执行失败", e);
    }
  }
}
