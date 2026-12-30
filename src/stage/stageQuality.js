/**
 * 舞台渲染画质档位：设置面板滑条四档吸附。
 *   - standard 标准：贴近原状，遮罩缓冲提到 512
 *   - high     高清：遮罩 1024 + 各向异性 8x + 完整 mipmap
 *   - ultra    超清：1.5× 超采样 + 遮罩 2048 + 各向异性 16x
 *   - extreme  极致：2× 超采样（受 GPU 帧缓冲上限钳制）+ 其余同超清
 * 移动端（siren:// 挂载链）分辨率单独钳制（resolutionScaleMobile/maxResolutionMobile，
 * 设备内存调优值：dpr 3 屏 high 恰好 dpr 直通、超采样档放缓），遮罩/各向异性与桌面共用。
 */

export const QUALITY_STORAGE_KEY = "stage.quality";
export const QUALITY_ORDER = ["standard", "high", "ultra", "extreme"];
export const DEFAULT_QUALITY = "high";

export const QUALITY_LABELS = {
  standard: "标准",
  high: "高清",
  ultra: "超清",
  extreme: "极致",
};

const BASE_PRESETS = {
  standard: {
    key: "standard",
    label: QUALITY_LABELS.standard,
    resolutionScale: 1,
    maxResolution: 4,
    resolutionScaleMobile: 1,
    maxResolutionMobile: 2.5,
    clippingMaskSize: 512,
    anisotropicLevel: 0,
    preferMipmap: false,
  },
  high: {
    key: "high",
    label: QUALITY_LABELS.high,
    resolutionScale: 1,
    maxResolution: 4,
    resolutionScaleMobile: 1,
    maxResolutionMobile: 3,
    clippingMaskSize: 1024,
    anisotropicLevel: 8,
    preferMipmap: true,
  },
  ultra: {
    key: "ultra",
    label: QUALITY_LABELS.ultra,
    resolutionScale: 1.5,
    maxResolution: 4.5,
    resolutionScaleMobile: 1.15,
    maxResolutionMobile: 3.25,
    clippingMaskSize: 2048,
    anisotropicLevel: 16,
    preferMipmap: true,
  },
  extreme: {
    key: "extreme",
    label: QUALITY_LABELS.extreme,
    resolutionScale: 2,
    maxResolution: 5,
    resolutionScaleMobile: 1.25,
    maxResolutionMobile: 3.5,
    clippingMaskSize: 2048,
    anisotropicLevel: 16,
    preferMipmap: true,
  },
};

export function normalizeQuality(value) {
  return value in BASE_PRESETS ? value : DEFAULT_QUALITY;
}

export function getQualityPreset(quality) {
  return { ...BASE_PRESETS[normalizeQuality(quality)] };
}

/** 计算渲染器分辨率倍率：dpr × 档位倍率，受档位上限与 GPU 帧缓冲上限钳制，防超采样越界黑屏；
 * isMobile 取预设的移动端分辨率档（设备内存调优值），桌面缺省不受影响 */
export function computeEffectiveResolution({
  dpr = 1,
  width = 0,
  height = 0,
  quality = DEFAULT_QUALITY,
  isMobile = false,
  maxRenderbufferSize = 4096,
} = {}) {
  const preset = getQualityPreset(quality);
  const scale = isMobile ? preset.resolutionScaleMobile : preset.resolutionScale;
  const cap = isMobile ? preset.maxResolutionMobile : preset.maxResolution;
  let res = Math.min((dpr > 0 ? dpr : 1) * scale, cap);
  const maxDim = Math.max(width, height);
  if (maxDim > 0 && maxRenderbufferSize > 0) {
    res = Math.min(res, Math.max(1, maxRenderbufferSize / maxDim));
  }
  return Math.max(1, Math.floor(res * 100) / 100);
}

/** 遮罩离屏缓冲边长：按 GPU MAX_TEXTURE_SIZE 向下取 2 的幂（最小 256） */
export function resolveClippingMaskSize(quality, maxTextureSize = 4096) {
  const limit = Math.min(
    BASE_PRESETS[normalizeQuality(quality)].clippingMaskSize,
    Math.max(256, maxTextureSize),
  );
  let pow2 = 256;
  while (pow2 * 2 <= limit) pow2 *= 2;
  return pow2;
}

/**
 * 提升 Cubism 遮罩离屏缓冲分辨率（库默认 256×256，眼部/发丝遮罩易呈锯齿）。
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

/** 给 BaseTexture 应用各向异性过滤与 mipmap 策略，有变化才标脏（TextureSystem 在下次 bind 时重应用样式）。
 * 移动端 ASTC 压缩直通纹理（resource.isAstcDirect）整段豁免：压缩纹理容器不吃各向异性/mipmap 样式 */
export function applyTextureQuality(baseTexture, quality, { mipmapModes = null } = {}) {
  if (!baseTexture || baseTexture.resource?.isAstcDirect) return false;
  const preset = getQualityPreset(quality);
  let changed = false;
  if (baseTexture.anisotropicLevel !== preset.anisotropicLevel) {
    // anisotropicLevel 是裸属性（无 setter 通知），须手动标脏样式
    baseTexture.anisotropicLevel = preset.anisotropicLevel;
    baseTexture.dirtyStyleId++;
    changed = true;
  }
  if (mipmapModes && baseTexture.mipmap !== mipmapModes.OFF) {
    const wantMipmap = preset.preferMipmap ? mipmapModes.ON : mipmapModes.POW2;
    if (baseTexture.mipmap !== wantMipmap) {
      baseTexture.mipmap = wantMipmap;
      changed = true;
    }
  }
  return changed;
}

let currentQuality = (() => {
  try {
    // 旧三档存储键迁移（l2d.renderQuality：low/high/ultra → 本模块 standard/high/ultra）：
    // 新键未落时读旧键换算一次，移动端从旧版本升级后档位不跳档
    if (!globalThis.localStorage?.getItem(QUALITY_STORAGE_KEY)) {
      const legacy = globalThis.localStorage?.getItem("l2d.renderQuality");
      const migrated = { low: "standard", high: "high", ultra: "ultra" }[legacy];
      if (migrated) globalThis.localStorage?.setItem(QUALITY_STORAGE_KEY, migrated);
    }
    return normalizeQuality(globalThis.localStorage?.getItem(QUALITY_STORAGE_KEY));
  } catch {
    return DEFAULT_QUALITY;
  }
})();

export const getQuality = () => currentQuality;

export function setQuality(quality) {
  currentQuality = normalizeQuality(quality);
  try {
    globalThis.localStorage?.setItem(QUALITY_STORAGE_KEY, currentQuality);
  } catch {}
  return currentQuality;
}
