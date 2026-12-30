// ASTC 压缩纹理渲染注入（移动端引擎侧）：
//   1) 能力探测：WEBGL_compressed_texture_astc 可用性（不支持时提取回退 PNG）
//   2) 两条上传路径（按 src/stage/renderQuality.js 当前档位分流）：
//      - 流畅档：AstcResource 单级压缩直通省显存，配合着色器注入完成直 alpha 预乘与 Y 修正
//      - 高清/超清档：AstcRgbaDecodedResource 借离屏 FBO 单次 GPU 绘制将 ASTC 硬件解码为
//        标准 top-down 预乘 RGBA8，再由 PixiJS 生成完整 mipmap 与各向异性过滤
//   3) 加载链注入：patched Texture.fromURL 按 blob URL 注册表分流 ASTC 产物

import { BaseTexture, MIPMAP_MODES, Resource, Texture, utils } from "pixi.js";
import { parseAstcBin } from "./astcBin.js";
import {
  getQualityPreset,
  getRenderQuality,
} from "../stage/renderQuality.js";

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
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    if (!astcSupport)
      console.info("[astc] WEBGL_compressed_texture_astc 不可用，贴图走 PNG 路径");
  }
  return astcSupport;
}

const astcUrls = new Map();

export const registerAstcUrl = (blobUrl, meta) => astcUrls.set(blobUrl, meta);
export const unregisterAstcUrl = (blobUrl) => astcUrls.delete(blobUrl);

const astcFormat = (blockWidth, blockHeight) => {
  const format = ASTC_FORMATS[`${blockWidth}x${blockHeight}`];
  if (!format)
    throw new Error(`ASTC 块尺寸未收录: ${blockWidth}x${blockHeight}`);
  return format;
};

// 单级 ASTC 压缩纹理直通资源（流畅档）：零解码显存开销
class AstcResource extends Resource {
  constructor(bytes, width, height, format) {
    super(width, height);
    this.data = bytes;
    this.format = format;
    this.isAstcDirect = true;
  }

  upload(renderer, _texture, _glTexture) {
    if (!renderer.context.extensions.astc)
      throw new Error("WEBGL_compressed_texture_astc textures are not supported");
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

// 每个 WebGL 上下文缓存一套全屏四边形 blit 管线（ASTC -> top-down 预乘 RGBA8）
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
  const aPos = gl.getAttribLocation(program, "a_pos");
  const vao = gl.createVertexArray ? gl.createVertexArray() : null;
  if (vao) gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  if (vao) {
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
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

/** GPU 硬件解码 ASTC -> 标准 top-down 预乘 RGBA8 资源（高清 / 超清档） */
class AstcRgbaDecodedResource extends Resource {
  constructor(bytes, width, height, format, rawBottomUp) {
    super(width, height);
    this.data = bytes;
    this.format = format;
    this.rawBottomUp = rawBottomUp;
    this.isAstcDirect = false;
  }

  upload(renderer, _baseTexture, glTexture) {
    const gl = renderer.gl;
    if (!renderer.context.extensions.astc)
      throw new Error("WEBGL_compressed_texture_astc textures are not supported");
    if (!this.data) return true;

    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevViewport = gl.getParameter(gl.VIEWPORT);
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    const srcTex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    try {
      const pipe = getBlitPipeline(gl);

      // 目标 RGBA8 存储（支持 PixiJS 后续生成完整 mipmap 与各向异性过滤）
      gl.activeTexture(gl.TEXTURE0);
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

      // 临时源 ASTC 纹理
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

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        glTexture.texture,
        0,
      );
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error(`ASTC 解码 FBO 不完整: 0x${status.toString(16)}`);

      gl.disable(gl.BLEND);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.CULL_FACE);
      gl.colorMask(true, true, true, true);
      gl.viewport(0, 0, this.width, this.height);

      gl.useProgram(pipe.program);
      if (pipe.vao) {
        gl.bindVertexArray(pipe.vao);
      } else {
        gl.bindBuffer(gl.ARRAY_BUFFER, pipe.vbo);
        gl.enableVertexAttribArray(pipe.aPos);
        gl.vertexAttribPointer(pipe.aPos, 2, gl.FLOAT, false, 0, 0);
      }
      gl.uniform1i(pipe.uTex, 0);
      gl.uniform1f(pipe.uFlipY, this.rawBottomUp ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (pipe.vao) gl.bindVertexArray(null);
      else gl.disableVertexAttribArray(pipe.aPos);
    } finally {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(srcTex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
      gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
      // 通知 PixiJS 同步渲染状态，并保持目标纹理绑定供紧接的 setStyle/generateMipmap 消费
      renderer.state.reset();
      renderer.shader.reset();
      renderer.geometry.reset();
      gl.activeTexture(prevActiveTex);
      gl.bindTexture(gl.TEXTURE_2D, glTexture.texture);
    }
    return true;
  }

  dispose() {
    this.data = null;
    super.dispose();
  }
}

/** ASTC 直通着色器源码改写：straightAlpha 补预乘，rawBottomUp 去掉顶点 Y 翻转 */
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
      .replace(
        "gl_FragColor = texture2D(s_texture0 , v_texCoord) * u_baseColor;",
        "vec4 _astcS = texture2D(s_texture0 , v_texCoord) * u_baseColor; " +
          "gl_FragColor = vec4(_astcS.rgb * _astcS.a, _astcS.a);",
      )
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

/** Cubism 渲染器 ASTC 直通适配（仅流畅直通模式注入；高清/超清 GPU 已输出预乘 top-down） */
export function patchCubismRendererStraightAlpha(internalModel, options) {
  const opts =
    typeof options === "boolean"
      ? { straightAlpha: options, rawBottomUp: false }
      : {
          straightAlpha: !!options?.straightAlpha,
          rawBottomUp: !!options?.rawBottomUp,
        };
  const renderer = internalModel?.renderer;
  if (!renderer || (!opts.straightAlpha && !opts.rawBottomUp) || renderer._astcStraightPatched)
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

/** 清理单条 blob URL 对应的 ASTC 注册与 Pixi 纹理缓存（会话回收时释放显存/内存） */
export function releaseBlobTexture(url) {
  unregisterAstcUrl(url);
  Texture.removeFromCache(url)?.destroy(false);
  BaseTexture.removeFromCache(url)?.destroy();
}

/** 清理已缓存的 ASTC Texture/BaseTexture（跨流畅↔高清重建舞台前调用） */
export function clearAstcTextureCache() {
  for (const url of astcUrls.keys()) {
    Texture.removeFromCache(url)?.destroy(false);
    BaseTexture.removeFromCache(url)?.destroy();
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
  const cached = utils.TextureCache[url];
  if (cached && !cached.destroyed) return cached;
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const payload = parseAstcBin(bytes);
  const format = astcFormat(payload.blockWidth, payload.blockHeight);
  const preset = getQualityPreset(getRenderQuality(), { isMobile: true });

  const baseTexture = preset.astcDecodeToRgba
    ? new BaseTexture(
        new AstcRgbaDecodedResource(
          payload.data,
          payload.width,
          payload.height,
          format,
          payload.rawBottomUp,
        ),
        { mipmap: MIPMAP_MODES.ON, anisotropicLevel: preset.anisotropicLevel },
      )
    : new BaseTexture(
        new AstcResource(payload.data, payload.width, payload.height, format),
        { mipmap: MIPMAP_MODES.OFF },
      );
  const texture = new Texture(baseTexture);
  BaseTexture.addToCache(baseTexture, url);
  Texture.addToCache(texture, url);
  return texture;
}
