// ASTC 压缩纹理渲染注入（移动端引擎侧）：
//   1) 能力探测：WEBGL_compressed_texture_astc 可用性（不支持时提取回退 PNG）
//   2) 两条上传路径（由当前画质档位决定，见 src/stage/renderQuality.js）：
//      - 流畅档（astcDecodeToRgba=false）：AstcResource 单级压缩纹理直通，省显存；
//        配合 Cubism 着色器注入完成直 alpha 预乘与 rawBottomUp 垂直坐标修正
//      - 高清/超清档（astcDecodeToRgba=true）：AstcRgbaDecodedResource 利用 GPU 离屏 FBO
//        将 ASTC 硬件解码为标准 top-down 预乘 RGBA8 纹理，随后由 PixiJS 自动生成全链
//        三线性 mipmap 与各向异性过滤，消除缩小锯齿与块内颠倒毛刺，且零 WASM 解码耗时
//   3) 加载链注入：patched Texture.fromURL 按 blob URL 注册表分流 ASTC 产物

import { BaseTexture, MIPMAP_MODES, Resource, Texture, utils } from "pixi.js";
import { parseAstcBin } from "./astcBin.js";
import {
  getQualityPreset,
  getRenderQuality,
} from "../stage/renderQuality.js";

// ASTC 块尺寸 -> GL 内部格式（WEBGL_compressed_texture_astc 规定值；RGBA 变体对
// RGB 内容同样成立——ASTC 恒带 alpha 通道编码）。@pixi/constants 无 ASTC 枚举，本地定数。
const ASTC_FORMATS = {
  "4x4": 0x93b0,
  "5x5": 0x93b1,
  "6x6": 0x93b2,
  "8x8": 0x93b3,
  "10x10": 0x93b4,
  "12x12": 0x93b5,
};

let astcSupport;

/** WEBGL_compressed_texture_astc 可用性（探测一次缓存）；不支持时提取回退 png 模式 */
export function detectAstcSupport() {
  if (astcSupport === undefined) {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    astcSupport = !!(gl && gl.getExtension("WEBGL_compressed_texture_astc"));
    // 主动释放探测用临时上下文，避免在 WebView 中长期占用 WebGL 上下文配额
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    if (!astcSupport)
      console.info("[astc] WEBGL_compressed_texture_astc 不可用，贴图走 PNG 路径");
  }
  return astcSupport;
}

// ASTC 产物注册表：blob URL -> 头元数据。fileStore 在产出 blob URL 时登记，
// patched Texture.fromURL 据此分流；会话回收时撤销，防泄漏悬挂键
const astcUrls = new Map();

export const registerAstcUrl = (blobUrl, meta) => astcUrls.set(blobUrl, meta);
export const unregisterAstcUrl = (blobUrl) => astcUrls.delete(blobUrl);

// 块尺寸 -> GL 内部格式；未收录的块尺寸说明容器/枚举失配，抛错早于上传
const astcFormat = (blockWidth, blockHeight) => {
  const format = ASTC_FORMATS[`${blockWidth}x${blockHeight}`];
  if (!format)
    throw new Error(`ASTC 块尺寸未收录: ${blockWidth}x${blockHeight}`);
  return format;
};

// 单级 ASTC 压缩纹理资源（流畅档）：宽高即容器声明尺寸，零解码显存开销
class AstcResource extends Resource {
  constructor(bytes, width, height, format) {
    super(width, height);
    this.data = bytes;
    this.format = format;
    this.isAstcDirect = true;
  }

  upload(renderer, _texture, _glTexture) {
    const extension = renderer.context.extensions.astc;
    if (!extension)
      throw new Error(
        "WEBGL_compressed_texture_astc textures are not supported",
      );
    if (!this.data) return true;
    renderer.gl.compressedTexImage2D(
      renderer.gl.TEXTURE_2D,
      0,
      this.format,
      this.width,
      this.height,
      0,
      this.data,
    );
    return true;
  }

  dispose() {
    this.data = null;
    super.dispose();
  }
}

// 每个 WebGL 上下文缓存一套轻量的全屏四边形 blit 管线（ASTC -> top-down 预乘 RGBA8）
const blitPipelines = new WeakMap();

const BLIT_VS = `
attribute vec2 a_pos;
uniform float u_flipY;
varying vec2 v_uv;
void main() {
  vec2 uv = a_pos * 0.5 + 0.5;
  v_uv = vec2(uv.x, u_flipY > 0.5 ? (1.0 - uv.y) : uv.y);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const BLIT_FS = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(c.rgb * c.a, c.a);
}`;

function getBlitPipeline(gl) {
  let pipe = blitPipelines.get(gl);
  if (pipe) return pipe;
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`ASTC blit 着色器编译失败: ${log}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, BLIT_VS);
  const fs = compile(gl.FRAGMENT_SHADER, BLIT_FS);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`ASTC blit 程序链接失败: ${log}`);
  }
  const vbo = gl.createBuffer();
  const prevBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
  const aPos = gl.getAttribLocation(program, "a_pos");
  // WebGL2 创建专属 VAO 隔离顶点属性配置，避免污染 PixiJS 默认 VAO/attrib 状态
  let vao = null;
  if (typeof gl.createVertexArray === "function") {
    const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(prevVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf);
  } else {
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.bindBuffer(gl.ARRAY_BUFFER, prevBuf);
  }
  pipe = {
    program,
    vbo,
    vao,
    aPos,
    uTex: gl.getUniformLocation(program, "u_tex"),
    uFlipY: gl.getUniformLocation(program, "u_flipY"),
  };
  blitPipelines.set(gl, pipe);
  return pipe;
}

/**
 * GPU 硬件解码 ASTC -> 标准 top-down 预乘 RGBA8 资源（高清 / 超清档）：
 * 首次 upload 时借临时 ASTC 纹理 + 离屏 FBO 单次绘制完成硬件解压、Y 轴精确翻转与
 * 直 alpha 预乘，释放临时纹理后由 PixiJS 接管生成全链 mipmap 与各向异性过滤。
 */
class AstcRgbaDecodedResource extends Resource {
  constructor(bytes, width, height, format, rawBottomUp) {
    super(width, height);
    this.data = bytes;
    this.format = format;
    this.rawBottomUp = rawBottomUp;
    this.isAstcDirect = false;
  }

  upload(renderer, baseTexture, glTexture) {
    const gl = renderer.gl;
    const extension = renderer.context.extensions.astc;
    if (!extension)
      throw new Error(
        "WEBGL_compressed_texture_astc textures are not supported",
      );
    if (!this.data) return true;

    // 完整保存并恢复 GL/VAO 状态，避免干扰 PixiJS 的批处理与 VAO 缓存
    const vaoExt =
      typeof gl.bindVertexArray === "function"
        ? null
        : gl.getExtension("OES_vertex_array_object");
    const prevVao =
      typeof gl.bindVertexArray === "function"
        ? gl.getParameter(gl.VERTEX_ARRAY_BINDING)
        : vaoExt
          ? gl.getParameter(vaoExt.VERTEX_ARRAY_BINDING_OES)
          : null;
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevViewport = gl.getParameter(gl.VIEWPORT);
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    const prevArrayBuf = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const prevBlend = gl.isEnabled(gl.BLEND);
    const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
    const prevDepth = gl.isEnabled(gl.DEPTH_TEST);
    const prevStencil = gl.isEnabled(gl.STENCIL_TEST);
    const prevCull = gl.isEnabled(gl.CULL_FACE);
    const prevColorMask = gl.getParameter(gl.COLOR_WRITEMASK);

    gl.activeTexture(gl.TEXTURE0);
    const prevTex0 = gl.getParameter(gl.TEXTURE_BINDING_2D);

    let srcTex = null;
    let fbo = null;
    let blitted = false;
    try {
      const pipe = getBlitPipeline(gl);
      if (typeof gl.bindVertexArray === "function") gl.bindVertexArray(null);
      else if (vaoExt) vaoExt.bindVertexArrayOES(null);

      // 目标 RGBA8 存储（与桌面 PNG 上传形态同构，支持后续 glGenerateMipmap）
      gl.bindTexture(gl.TEXTURE_2D, glTexture.texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        this.width,
        this.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      // 临时源 ASTC 纹理（硬件采样零 CPU 解码开销）
      srcTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.compressedTexImage2D(
        gl.TEXTURE_2D,
        0,
        this.format,
        this.width,
        this.height,
        0,
        this.data,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        glTexture.texture,
        0,
      );

      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        gl.disable(gl.BLEND);
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.STENCIL_TEST);
        gl.disable(gl.CULL_FACE);
        gl.colorMask(true, true, true, true);
        gl.viewport(0, 0, this.width, this.height);

        gl.useProgram(pipe.program);
        if (pipe.vao && typeof gl.bindVertexArray === "function") {
          gl.bindVertexArray(pipe.vao);
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, pipe.vbo);
          gl.enableVertexAttribArray(pipe.aPos);
          gl.vertexAttribPointer(pipe.aPos, 2, gl.FLOAT, false, 0, 0);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, srcTex);
        gl.uniform1i(pipe.uTex, 0);
        // rawBottomUp=true：源 ASTC 的 v=0 为底边，翻转写入目标 RGBA 的 top-down 布局
        gl.uniform1f(pipe.uFlipY, this.rawBottomUp ? 1.0 : 0.0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (!pipe.vao) gl.disableVertexAttribArray(pipe.aPos);
        blitted = true;
      }
    } catch (err) {
      console.warn("[astc] GPU 解码 blit 失败，回退压缩直通", err);
    } finally {
      if (fbo) gl.deleteFramebuffer(fbo);
      if (srcTex) gl.deleteTexture(srcTex);
      if (typeof gl.bindVertexArray === "function") gl.bindVertexArray(prevVao);
      else if (vaoExt) vaoExt.bindVertexArrayOES(prevVao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.useProgram(prevProgram);
      if (prevViewport) {
        gl.viewport(
          prevViewport[0],
          prevViewport[1],
          prevViewport[2],
          prevViewport[3],
        );
      }
      if (prevBlend) gl.enable(gl.BLEND);
      else gl.disable(gl.BLEND);
      if (prevScissor) gl.enable(gl.SCISSOR_TEST);
      else gl.disable(gl.SCISSOR_TEST);
      if (prevDepth) gl.enable(gl.DEPTH_TEST);
      else gl.disable(gl.DEPTH_TEST);
      if (prevStencil) gl.enable(gl.STENCIL_TEST);
      else gl.disable(gl.STENCIL_TEST);
      if (prevCull) gl.enable(gl.CULL_FACE);
      else gl.disable(gl.CULL_FACE);
      if (prevColorMask) {
        gl.colorMask(
          prevColorMask[0],
          prevColorMask[1],
          prevColorMask[2],
          prevColorMask[3],
        );
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, prevArrayBuf);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, prevTex0);
      gl.activeTexture(prevActiveTex);
      // 保持目标纹理处于当前绑定态，供 PixiJS 紧接执行的 setStyle/generateMipmap 消费
      gl.bindTexture(gl.TEXTURE_2D, glTexture.texture);
      // 同步重置 PixiJS 着色器与几何缓存（无专属 VAO 的 WebGL1 下避免属性状态陈旧）
      renderer.shader?.reset?.();
      renderer.geometry?.reset?.();
    }

    if (!blitted) {
      // 兜底回退：压缩块直传且关 mipmap，保证不会渲染成黑块
      this.isAstcDirect = true;
      baseTexture.mipmap = MIPMAP_MODES.OFF;
      gl.compressedTexImage2D(
        gl.TEXTURE_2D,
        0,
        this.format,
        this.width,
        this.height,
        0,
        this.data,
      );
    }
    return true;
  }

  dispose() {
    this.data = null;
    super.dispose();
  }
}

/**
 * 纯逻辑着色器源码改写（便于单测直接验证）：
 * - straightAlpha：ASTC 直通纹理在片元输出前补 rgb *= a，消除透明区白框与半透明亮边
 * - rawBottomUp：ASTC 未做块行逆序时纹理 v=0 已是 Unity 底边，与 Cubism a_texCoord.y
 *   同向，去掉顶点着色器的 `v_texCoord.y = 1.0 - v_texCoord.y;` 避免整体倒立与块内锯齿
 */
export function rewriteCubismAstcShader(
  source,
  { straightAlpha = false, rawBottomUp = false } = {},
) {
  let out = source;
  if (rawBottomUp && out.includes("v_texCoord.y = 1.0 - v_texCoord.y;")) {
    out = out.replace("v_texCoord.y = 1.0 - v_texCoord.y;", "");
  }
  if (straightAlpha) {
    out = out
      // 打包版 4.0 源（colorPatches 未装时兜底）
      .replace(
        "gl_FragColor = texture2D(s_texture0 , v_texCoord) * u_baseColor;",
        "vec4 _astcS = texture2D(s_texture0 , v_texCoord) * u_baseColor; " +
          "gl_FragColor = vec4(_astcS.rgb * _astcS.a, _astcS.a);",
      )
      // colorPatches（l2d/fx/colorPatches.js）换上的官方 4.2 源：普通绘制与遮罩绘制尾式
      .replace(
        "gl_FragColor = vec4(color.rgb, color.a);",
        "gl_FragColor = vec4(color.rgb * color.a, color.a);",
      )
      .replace(
        "gl_FragColor = col_formask;",
        "gl_FragColor = vec4(col_formask.rgb * col_formask.a, col_formask.a);",
      );
  }
  return out;
}

/**
 * Cubism 渲染器 ASTC 直通适配（仅流畅直通模式启用；高清/超清 GPU 解码后已是标准
 * top-down 预乘 RGBA8，不需要注入）。
 * 第二参数兼容历史布尔值（true = { straightAlpha: true, rawBottomUp: false }）。
 */
export function patchCubismRendererStraightAlpha(internalModel, options) {
  const opts =
    typeof options === "boolean"
      ? { straightAlpha: options, rawBottomUp: false }
      : {
          straightAlpha: !!options?.straightAlpha,
          rawBottomUp: !!options?.rawBottomUp,
        };
  const renderer = internalModel?.renderer;
  if (
    !renderer ||
    (!opts.straightAlpha && !opts.rawBottomUp) ||
    renderer._astcStraightPatched
  )
    return;
  renderer._astcStraightPatched = true;
  const originalStartUp = renderer.startUp.bind(renderer);
  renderer.startUp = (gl) => {
    if (gl && !gl._astcSourceShim) {
      const originalShaderSource = gl.shaderSource.bind(gl);
      gl.shaderSource = (shader, source) =>
        originalShaderSource(shader, rewriteCubismAstcShader(source, opts));
      gl._astcSourceShim = true;
    }
    return originalStartUp(gl);
  };
}

/** 清理已缓存的 ASTC Texture/BaseTexture（画质在流畅↔高清间切换重挂前调用） */
export function clearAstcTextureCache() {
  for (const url of astcUrls.keys()) {
    const tex = Texture.removeFromCache(url);
    tex?.destroy(false);
    const base = BaseTexture.removeFromCache(url);
    base?.destroy();
  }
}

/** 引擎注入：patched Texture.fromURL，ASTC 产物走压缩纹理构造，其余原样放行 */
export function registerAstcTextureSupport() {
  if (registerAstcTextureSupport._patched) return;
  registerAstcTextureSupport._patched = true;
  const original = Texture.fromURL;
  Texture.fromURL = (url, options) => {
    const meta = astcUrls.get(url);
    if (!meta) return original.call(Texture, url, options);
    return buildAstcTexture(url, meta);
  };
}

async function buildAstcTexture(url, _meta) {
  // 直接读 TextureCache：PixiJS v6 的 Texture.from(url, {}, true) 在严格模式下未命中会抛错
  const cached = utils.TextureCache[url];
  if (cached && !cached.destroyed) return cached;
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const payload = parseAstcBin(bytes); // 全量校验 + 块数据切片
  const format = astcFormat(payload.blockWidth, payload.blockHeight);
  const preset = getQualityPreset(getRenderQuality(), { isMobile: true });

  let baseTexture;
  if (preset.astcDecodeToRgba) {
    // 高清 / 超清：GPU 硬件解码为预乘 RGBA8 并开启完整 mipmap 与各向异性过滤
    baseTexture = new BaseTexture(
      new AstcRgbaDecodedResource(
        payload.data,
        payload.width,
        payload.height,
        format,
        payload.rawBottomUp,
      ),
      {
        mipmap: MIPMAP_MODES.ON,
        anisotropicLevel: preset.anisotropicLevel,
      },
    );
  } else {
    // 流畅档：单级压缩直通，显式关闭 mipmap（压缩格式禁止 glGenerateMipmap）
    baseTexture = new BaseTexture(
      new AstcResource(payload.data, payload.width, payload.height, format),
      { mipmap: MIPMAP_MODES.OFF },
    );
  }
  const texture = new Texture(baseTexture);
  BaseTexture.addToCache(baseTexture, url);
  Texture.addToCache(texture, url);
  return texture;
}
