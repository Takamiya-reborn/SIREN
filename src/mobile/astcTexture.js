// ASTC 压缩纹理直通（引擎侧）：ASTCBIN 容器 -> GPU 压缩纹理上传，跳过逐像素解码
// 与 PNG 编码（P2a）。字节级解析在 astcBin.js（纯逻辑），本模块只管三件事：
//   1) 能力探测：WEBGL_compressed_texture_astc 可用性（提取模式翻转依据，不支持时
//      回退 textureMode png）
//   2) AstcResource：单级 mip 的 compressedTexImage2D 上传（pixi v6 的
//      CompressedTextureResource 对 ASTC 不可用——_formatToExtension 不认 ASTC 格式
//      且块尺寸硬编码 4x4，故自写 Resource 子类）
//   3) 加载链注入：pixi-live2d-display 的贴图经 Texture.fromURL（ImageResource），
//      blob URL 无扩展名，ImageResource 无法解码压缩数据；patched fromURL 按注册表
//      识别 ASTC 产物走压缩纹理构造，其余原样放行
//
// 依赖注入方向：fileStore 在 put/hydrate 时嗅探 ASTCBIN 头并把元数据经 registerAstcUrl
// 传入（resolve 产出 blob URL 时注册），本模块不感知虚拟路径与会话机制。

import { BaseTexture, MIPMAP_MODES, Resource, Texture } from "pixi.js";
import { parseAstcBin, parseAstcBinHeader } from "./astcBin.js";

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
      canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    astcSupport = !!(gl && gl.getExtension("WEBGL_compressed_texture_astc"));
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

// 单级 ASTC 压缩纹理资源：宽高即容器声明尺寸（UV 归一化口径与 PNG 路径一致）。
// GL 规定 compressedTexImage2D 的数据长度按 ceil(dim/block)*block 计，传声明宽高
// 与块数尺寸的数据即合规（与提取端 readAstcRaw 的块数校验同口径）
class AstcResource extends Resource {
  constructor(bytes, width, height, format) {
    super(width, height);
    this.data = bytes;
    this.format = format;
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

/**
 * Cubism 渲染器直 alpha 适配。打包版 CubismRenderer_WebGL 硬编码预乘管线：片元
 * 着色器 texture2D * u_baseColor 直接输出、blendFunc ONE/ONE_MINUS_SRC_ALPHA，
 * 且无非预乘变体（setupShaderProgram 对 isPremultipliedAlpha=false 直接报错）。
 * 桌面 PNG 路径 pixi 上传时已预乘，语义一致；ASTC 压缩数据解码是直 alpha——
 * 图集透明区 texel（rgb=1, a=0）按预乘混合 src.rgb×1 + dst×0 = 纯白，本应隐形的
 * 命中分区网格（摸头/摸身等采样图集透明区）整块显形成不透明白框，半透明边缘
 * 同理偏亮。
 * 注入点：编译着色器的方法在 CubismShader_WebGL 单例上（模块私有、首次绘制才
 * 实例化，渲染器实例拿不到）；而 gl 上下文经 renderer.startUp 注入且先于任何
 * 着色器编译（首次渲染 _render -> updateWebGLContext -> startUp -> drawModel）。
 * 在实例上包 startUp，给 gl.shaderSource 套重写 shim——Cubism 片元在编译期于
 * 输出前 rgb *= a，纹理保持直 alpha，管线语义恢复一致。注意分层：l2d/fx/
 * colorPatches.js 的调色板补丁会把三个片元整源换成官方 4.2 源且装在更外层
 * （startUp 内 setGl 时再包，晚于本 shim），本 shim 拿到的是替换后的源——4.0
 * 与 4.2 两套尾式模板都要注入（见 rewrite）。gl 与 pixi 共享，但重写按字面
 * 模板匹配，pixi 自身的着色器源不命中、原样放行；遮罩生成片元只用 alpha
 * 通道（预乘不改 alpha），不动。
 * hasStraightAlpha 由调用方按会话判定（fileStore.hasAstcTextures）：PNG 会话纹理
 * 已预乘，注入会二次预乘（半透明边缘发暗），不打补丁。
 */
export function patchCubismRendererStraightAlpha(internalModel, hasStraightAlpha) {
  const renderer = internalModel?.renderer;
  if (!renderer || !hasStraightAlpha || renderer._astcStraightPatched) return;
  renderer._astcStraightPatched = true;
  const rewrite = (src) =>
    src
      // 打包版 4.0 源（colorPatches 未装时兜底）
      .replace(
        "gl_FragColor = texture2D(s_texture0 , v_texCoord) * u_baseColor;",
        "vec4 _astcS = texture2D(s_texture0 , v_texCoord) * u_baseColor; " +
          "gl_FragColor = vec4(_astcS.rgb * _astcS.a, _astcS.a);",
      )
      // colorPatches（l2d/fx/colorPatches.js，外层整源替换先于本 shim）换上的
      // 官方 4.2 源：普通绘制尾式与遮罩绘制尾式各补一处
      .replace(
        "gl_FragColor = vec4(color.rgb, color.a);",
        "gl_FragColor = vec4(color.rgb * color.a, color.a);",
      )
      .replace(
        "gl_FragColor = col_formask;",
        "gl_FragColor = vec4(col_formask.rgb * col_formask.a, col_formask.a);",
      );
  const originalStartUp = renderer.startUp.bind(renderer);
  // updateWebGLContext 在上下文丢失重连时会再跑，已套 shim 的 gl 直接放行
  renderer.startUp = (gl) => {
    if (gl && !gl._astcSourceShim) {
      const originalShaderSource = gl.shaderSource.bind(gl);
      gl.shaderSource = (shader, source) => originalShaderSource(shader, rewrite(source));
      gl._astcSourceShim = true;
    }
    return originalStartUp(gl);
  };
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

async function buildAstcTexture(url, meta) {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const payload = parseAstcBin(bytes); // 全量校验 + 块数据切片
  const format = astcFormat(payload.blockWidth, payload.blockHeight);
  // mipmap 必须显式关闭：BaseTexture 默认 MIPMAP_MODES.POW2，2 的幂尺寸（2048² 等）
  // 会触发 glGenerateMipmap——WebGL1 对压缩格式不允许生成 mip（容器只有单级数据），
  // 报 GL_INVALID_OPERATION "Can not generate mips"，mip 链残缺纹理不完整，
  // 采样时整串 "texture not renderable"（模型渲染成黑/白块）
  const baseTexture = new BaseTexture(
    new AstcResource(payload.data, payload.width, payload.height, format),
    { mipmap: MIPMAP_MODES.OFF },
  );
  const texture = new Texture(baseTexture);
  // 与 Texture.fromURL 原路径同口径：按 URL 入缓存，重复取用免二次构造
  BaseTexture.addToCache(baseTexture, url);
  Texture.addToCache(texture, url);
  return texture;
}
