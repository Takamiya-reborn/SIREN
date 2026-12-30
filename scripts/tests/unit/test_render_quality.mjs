// 移动端 ASTC 档位桥单测（node scripts/tests/unit/test_render_quality.mjs，在仓库根目录跑）。
// renderQuality.js 在四档画质合流后只承担一件事：把 stageQuality.js 的档位键映射为
// ASTC 上传预置（直通 vs GPU 解码）。通用画质函数（分辨率钳制/遮罩缓冲/贴图过滤）
// 已归 stageQuality.js，覆盖见 test_stage_quality.mjs。
// ASTC 着色器改写与冷加载段保留：全合成数据，不依赖浏览器 DOM 或真实资产。
import { suite } from "../helpers/suite.mjs";
import {
  getQualityPreset,
  getRenderQuality,
  registerQualityResetHook,
  runQualityResetHooks,
} from "../../../src/stage/renderQuality.js";
import { setQuality, getQuality } from "../../../src/stage/stageQuality.js";

const { check, eq, section, finish } = suite("ASTC 档位桥");

section("档位 → ASTC 上传预置映射");
eq("桥转发 stageQuality 权威档位", getRenderQuality(), getQuality());
check("standard 走压缩直通", getQualityPreset("standard").astcDecodeToRgba === false);
for (const q of ["high", "ultra", "extreme"]) {
  const p = getQualityPreset(q);
  check(`${q} 走 GPU 解码 + mipmap`, p.astcDecodeToRgba === true && p.preferMipmap === true);
}
check("解码档各向异性档位单调不降", getQualityPreset("high").anisotropicLevel <= getQualityPreset("ultra").anisotropicLevel);
check("未知档位回退当前档预置", getQualityPreset("bogus") === getQualityPreset(getQuality()));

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

    const saved = getQuality();
    setQuality("standard");
    const texLow = await Texture.fromURL(testUrl);
    check("标准档冷启动构造成功且不抛错", !!texLow?.baseTexture);
    eq("标准档使用直通压缩资源", texLow.baseTexture.resource?.isAstcDirect, true);

    clearAstcTextureCache();
    setQuality("high");
    const texHigh = await Texture.fromURL(testUrl);
    check("高清档冷启动构造成功且不抛错", !!texHigh?.baseTexture);
    eq("高清档使用 GPU 解码资源", texHigh.baseTexture.resource?.isAstcDirect, false);
    eq("高清档启用各向异性过滤 8", texHigh.baseTexture.anisotropicLevel, 8);

    clearAstcTextureCache();
    setQuality(saved);
  } finally {
    unregisterAstcUrl(testUrl);
    globalThis.fetch = origFetch;
  }
}

finish();
