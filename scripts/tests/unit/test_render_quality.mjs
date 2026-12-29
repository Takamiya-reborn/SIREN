// 渲染画质预设、分辨率安全上限、遮罩缓冲尺寸、贴图过滤与 ASTC 着色器改写单测。
// 全合成数据，不依赖浏览器 DOM 或真实资产。
import { suite } from "../helpers/suite.mjs";
import {
  DEFAULT_QUALITY,
  applyClippingMaskSize,
  applyTextureQuality,
  computeEffectiveResolution,
  getQualityPreset,
  getRenderQuality,
  nextQuality,
  normalizeQuality,
  registerQualityResetHook,
  resolveClippingMaskSize,
  runQualityResetHooks,
  setRenderQuality,
} from "../../../src/stage/renderQuality.js";

const { check, eq, section, finish } = suite("渲染画质与 ASTC 着色器");

section("档位归一、循环与持久化");
eq("默认档位为 low", DEFAULT_QUALITY, "low");
eq("非法值回退默认", normalizeQuality("invalid"), "low");
eq("low -> high", nextQuality("low"), "high");
eq("high -> ultra", nextQuality("high"), "ultra");
eq("ultra -> low", nextQuality("ultra"), "low");

const saved = getRenderQuality();
setRenderQuality("ultra");
eq("写入 ultra 生效", getRenderQuality(), "ultra");
setRenderQuality("low");
eq("写入 low 生效", getRenderQuality(), "low");
setRenderQuality(saved);

section("桌面/移动画质预设区分");
const lowMob = getQualityPreset("low", { isMobile: true });
const highMob = getQualityPreset("high", { isMobile: true });
const ultraMob = getQualityPreset("ultra", { isMobile: true });
const ultraDesk = getQualityPreset("ultra", { isMobile: false });
eq("流畅档关闭 ASTC GPU 解码", lowMob.astcDecodeToRgba, false);
eq("高清档开启 ASTC GPU 解码与 mipmap", highMob.astcDecodeToRgba && highMob.preferMipmap, true);
eq("超清档移动超采样 1.15", ultraMob.resolutionScale, 1.15);
eq("超清档桌面超采样 1.5", ultraDesk.resolutionScale, 1.5);
check("各向异性档位递增", lowMob.anisotropicLevel < highMob.anisotropicLevel && highMob.anisotropicLevel < ultraMob.anisotropicLevel);

section("分辨率计算与 GPU 帧缓冲封顶");
eq(
  "手机高清 3x DPR 保持原生 3",
  computeEffectiveResolution({ dpr: 3, width: 900, height: 400, quality: "high", isMobile: true, maxRenderbufferSize: 4096 }),
  3,
);
eq(
  "手机超清 3x DPR 受移动上限 3.25 封顶",
  computeEffectiveResolution({ dpr: 3, width: 900, height: 400, quality: "ultra", isMobile: true, maxRenderbufferSize: 4096 }),
  3.25,
);
check(
  "视口宽大且 GPU 上限 4096 时安全钳制不超过 MAX_RENDERBUFFER_SIZE",
  computeEffectiveResolution({ dpr: 3, width: 2400, height: 1080, quality: "ultra", isMobile: true, maxRenderbufferSize: 4096 }) * 2400 <= 4096,
);
eq(
  "异常 DPR 回退 1",
  computeEffectiveResolution({ dpr: 0, width: 800, height: 600, quality: "high" }),
  1,
);

section("Cubism 遮罩离屏缓冲尺寸与同步 setGL");
eq("桌面 low 遮罩 512", resolveClippingMaskSize("low", 4096), 512);
eq("桌面 high 遮罩 1024", resolveClippingMaskSize("high", 4096), 1024);
eq("桌面 ultra 遮罩 2048", resolveClippingMaskSize("ultra", 4096), 2048);
eq("移动 low 遮罩 256", resolveClippingMaskSize("low", 4096, { isMobile: true }), 256);
eq("移动 high 遮罩 512", resolveClippingMaskSize("high", 4096, { isMobile: true }), 512);
eq("移动 ultra 遮罩 1024", resolveClippingMaskSize("ultra", 4096, { isMobile: true }), 1024);
eq("受 GPU MAX_TEXTURE_SIZE=1024 封顶", resolveClippingMaskSize("ultra", 1024), 1024);
eq("非 2 的幂上限向下取整到 2 的幂", resolveClippingMaskSize("ultra", 1500), 1024);

{
  let curSize = 256;
  let glRebound = null;
  const fakeGl = { id: "gl" };
  const fakeRenderer = {
    gl: fakeGl,
    _clippingManager: { setGL: (g) => (glRebound = g) },
    getModel: () => ({ isUsingMasking: () => true }),
    getClippingMaskBufferSize: () => curSize,
    setClippingMaskBufferSize: (s) => {
      curSize = s;
      // 模拟库内重建 _clippingManager 后需要重新 setGL
      fakeRenderer._clippingManager = { setGL: (g) => (glRebound = g) };
    },
  };
  check("升级遮罩缓冲返回 true", applyClippingMaskSize({ renderer: fakeRenderer }, 1024));
  eq("遮罩缓冲已升至 1024", curSize, 1024);
  eq("重建管理器后已重新绑定 gl", glRebound, fakeGl);
}

section("贴图过滤应用与 ASTC 直通豁免");
{
  const MIPMAP_MODES = { OFF: 0, POW2: 1, ON: 2 };
  let updated = 0;
  const texNormal = {
    anisotropicLevel: 0,
    mipmap: MIPMAP_MODES.POW2,
    resource: { isAstcDirect: false },
    update: () => updated++,
  };
  applyTextureQuality(texNormal, "ultra", { isMobile: true, mipmapModes: MIPMAP_MODES });
  eq("移动超清纹理开启各向异性 4", texNormal.anisotropicLevel, 4);
  eq("普通纹理切换 MIPMAP_MODES.ON", texNormal.mipmap, MIPMAP_MODES.ON);
  eq("触发一次 update", updated, 1);

  let directUpdated = 0;
  const texDirect = {
    anisotropicLevel: 0,
    mipmap: MIPMAP_MODES.OFF,
    resource: { isAstcDirect: true },
    update: () => directUpdated++,
  };
  applyTextureQuality(texDirect, "ultra", { isMobile: true, mipmapModes: MIPMAP_MODES });
  eq("ASTC 直通纹理保持 OFF 不触发 mipmap", texDirect.mipmap, MIPMAP_MODES.OFF);
  eq("ASTC 直通纹理不触发 update", directUpdated, 0);
}

section("质量重置钩子注册与调用");
{
  let called = 0;
  const off = registerQualityResetHook(() => called++);
  runQualityResetHooks();
  eq("重置钩子触发", called, 1);
  off();
  runQualityResetHooks();
  eq("注销后不再触发", called, 1);
}

section("ASTC 直通着色器源码改写（不依赖浏览器环境）");
{
  // 直接导入 astcTexture 的纯函数 rewriteCubismAstcShader（Node 环境仅检查纯文本变换）
  const { rewriteCubismAstcShader } = await import("../../../src/mobile/astcTexture.js");

  const vs =
    "attribute vec4 a_position;attribute vec2 a_texCoord;varying vec2 v_texCoord;uniform mat4 u_matrix;void main(){   gl_Position = u_matrix * a_position;   v_texCoord = a_texCoord;   v_texCoord.y = 1.0 - v_texCoord.y;}";
  const vsFixed = rewriteCubismAstcShader(vs, { straightAlpha: true, rawBottomUp: true });
  check("rawBottomUp=true 去掉顶点着色器 Y 翻转", !vsFixed.includes("1.0 - v_texCoord.y"));
  const vsUnchanged = rewriteCubismAstcShader(vs, { straightAlpha: true, rawBottomUp: false });
  check("rawBottomUp=false 保留顶点着色器 Y 翻转", vsUnchanged.includes("1.0 - v_texCoord.y"));

  const fs42 =
    "precision mediump float;varying vec2 v_texCoord;void main(){ vec4 color = vec4(1.0); gl_FragColor = vec4(color.rgb, color.a);}";
  const fsFixed = rewriteCubismAstcShader(fs42, { straightAlpha: true, rawBottomUp: true });
  check("straightAlpha=true 注入 4.2 预乘公式", fsFixed.includes("vec4(color.rgb * color.a, color.a)"));

  const fsMask =
    "precision mediump float;void main(){ vec4 col_formask = vec4(1.0); gl_FragColor = col_formask;}";
  const fsMaskFixed = rewriteCubismAstcShader(fsMask, { straightAlpha: true, rawBottomUp: false });
  check("straightAlpha=true 注入遮罩片元预乘公式", fsMaskFixed.includes("col_formask.rgb * col_formask.a"));
}

section("ASTC Texture.fromURL 首次加载（未命中缓存不抛错）");
{
  const { Texture } = await import("pixi.js");
  const { packAstcTexture, readAstcRaw } = await import("../../extract/core/texture.js");
  const {
    clearAstcTextureCache,
    registerAstcTextureSupport,
    registerAstcUrl,
    unregisterAstcUrl,
  } = await import("../../../src/mobile/astcTexture.js");

  registerAstcTextureSupport();
  const fakeRaw = readAstcRaw(
    { name: "t", textureFormat: "ASTC_RGBA_4x4", width: 8, height: 8, data: new Uint8Array(4 * 16) },
    null,
    { flip: false },
  );
  const packed = packAstcTexture(fakeRaw);
  const testUrl = "blob:https://localhost/test-astc-cold-miss";
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    arrayBuffer: async () => packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength),
  });
  try {
    registerAstcUrl(testUrl, { width: 8, height: 8, blockWidth: 4, blockHeight: 4, rawBottomUp: true });

    setRenderQuality("low");
    const texLow = await Texture.fromURL(testUrl);
    check("流畅档冷启动构造成功且不抛错", !!texLow?.baseTexture);
    eq("流畅档使用直通压缩资源", texLow.baseTexture.resource?.isAstcDirect, true);

    clearAstcTextureCache();
    setRenderQuality("high");
    const texHigh = await Texture.fromURL(testUrl);
    check("高清档冷启动构造成功且不抛错", !!texHigh?.baseTexture);
    eq("高清档使用 GPU 解码资源", texHigh.baseTexture.resource?.isAstcDirect, false);
    eq("高清档启用移动各向异性过滤 2", texHigh.baseTexture.anisotropicLevel, 2);

    clearAstcTextureCache();
  } finally {
    unregisterAstcUrl(testUrl);
    globalThis.fetch = origFetch;
    setRenderQuality(saved);
  }
}

finish();
