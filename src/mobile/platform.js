// 移动端平台装配：
// 1) 向 src/platform/assets.js 注册 siren:// 虚拟路径翻译（本项目代码的取数边界）
// 2) pixi-live2d-display 引擎注入：Live2DLoader 中间件把虚拟路径翻译成 blob URL——
//    settings.url 保持虚拟地址，默认 resolveURL（url.resolve 对虚拟地址拼相对路径）
//    天然在虚拟空间工作，仅取数边界需要翻译
// 3) ASTC 压缩纹理直通（P2a）：贴图不逐像素解码，ASTCBIN 容器经 patched
//    Texture.fromURL 构造压缩纹理直喂 GPU；实现与注册表见 astcTexture.js

import { Capacitor } from "@capacitor/core";
import { fileStore } from "./fileStore.js";
import { registerAssets } from "../platform/assets.js";
import { Live2DFactory, Live2DLoader } from "pixi-live2d-display/cubism4";
import {
  clearAstcTextureCache,
  patchCubismRendererStraightAlpha,
  registerAstcTextureSupport,
} from "./astcTexture.js";
import { shizukuNative } from "./shizuku.js";
import {
  getQualityPreset,
  getRenderQuality,
  registerQualityResetHook,
} from "../stage/renderQuality.js";

// 诊断日志直通 logcat（SIREN tag）：桥日志已关（capacitor.config.json
// android.loggingBehavior none，否则每个 readChunk 的 512KB 返回值都会被整段
// 序列化进日志拖垮提取），console 不再转发 logcat——console.* 镜像进原生
// log 方法，排障不依赖 Capacitor 日志链。全局兜底：未处理 rejection 与
// window.onerror 也走这里（静默挂载失败的唯一线索）
if (Capacitor.isNativePlatform()) {
  const stringify = (a) => {
    if (typeof a === "string") return a;
    // Error 的 JSON 形态是 {}，必须展开 message/stack 才有诊断价值
    if (a instanceof Error) return `${a.message}\n${a.stack ?? ""}`;
    try {
      return JSON.stringify(a) ?? String(a);
    } catch {
      return String(a);
    }
  };
  for (const level of ["info", "warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      shizukuNative
        .log({ level, msg: args.map(stringify).join(" ").slice(0, 2000) })
        .catch(() => {});
    };
  }
  addEventListener("unhandledrejection", (e) => {
    console.error("[unhandledrejection]", stringify(e.reason));
  });
  addEventListener("error", (e) => {
    console.error("[window.onerror]", e.message, `${e.filename}:${e.lineno}`);
  });
}

// 取数边界翻译：siren:// -> blob URL；其余 URL（public/ 资产 lua/ 基线等）原样直取
registerAssets({
  resolve: (url) => (url.startsWith("siren://") ? fileStore.resolve(url) : url),
});

// 引擎旁路取数翻译（协议层垫片）：spine 链（pixi Loader 骨架/atlas 走 XHR、图集页走 IMG）、
// 静态立绘链与侧栏缩略图（<img>）不经 Live2DLoader，siren:// 虚拟地址在这里统一翻译。
// 翻译失败（会话不存在/产物缺失）保留原地址，让请求自然失败以暴露真实 URL
const origOpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, url, ...rest) {
  if (typeof url === "string" && url.startsWith("siren://")) {
    try {
      url = fileStore.resolve(url);
    } catch {
      // 翻译失败按原地址走，失败报错里能看见原始虚拟路径
    }
  }
  return origOpen.call(this, method, url, ...rest);
};
const imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
Object.defineProperty(HTMLImageElement.prototype, "src", {
  set(value) {
    if (typeof value === "string" && value.startsWith("siren://")) {
      try {
        value = fileStore.resolve(value);
      } catch {
        // 同 XHR：保留原地址让失败可诊断
      }
    }
    return imgSrcDesc.set.call(this, value);
  },
  get() {
    return imgSrcDesc.get.call(this);
  },
  configurable: true,
});

// ASTC 加载注入：patched Texture.fromURL 按注册表分流（桌面 dev 无 siren:// 产物，
// 注册表恒空，patch 原样放行）
registerAstcTextureSupport();
// 画质在流畅（ASTC 直通）与高清/超清（GPU 解码 RGBA8）间切换重挂时清掉旧 ASTC 纹理缓存
registerQualityResetHook(clearAstcTextureCache);

// 引擎取数边界翻译（两层）：
// 1) Live2DLoader 中间件：模型入口 JSON 的 fetch（此时 settings 尚未创建，URL 原始为 siren://）
// 2) settings.resolveURL 覆写：settings.url 保持虚拟地址，库默认 resolveURL 在虚拟空间拼出
//    相对资源地址（moc3/motions/physics/贴图），覆写后翻译成 blob URL 交 XHR/Image——
//    第三方取数点（hud 的 settings.resolveURL 消费）随之自动获得可 fetch 地址
Live2DLoader.middlewares.unshift((context, next) => {
  if (typeof context.url === "string" && context.url.startsWith("siren://")) {
    context.url = fileStore.resolve(context.url);
  }
  return next();
});

// jsonToSettings 之后插（settings 就绪即覆写 resolveURL）：运行时数组前面还有
// ZipLoader/FileLoader 两次 unshift（基础数组下标 1 → 实际 3），硬编码下标必错位，
// 错插到 jsonToSettings 之前时 context.settings 尚为 undefined，覆写永不生效——
// moc3/贴图/动作的 XHR 将拿到未翻译的 siren:// 报 Network error
Live2DFactory.live2DModelMiddlewares.splice(
  Live2DFactory.live2DModelMiddlewares.indexOf(Live2DFactory.jsonToSettings) + 1,
  0,
  (context, next) => {
    const settings = context.settings;
    console.info(
      `[platform] override 检查: settings.url=${String(settings?.url).slice(0, 60)}`,
    );
    if (
      settings &&
      typeof settings.url === "string" &&
      settings.url.startsWith("siren://")
    ) {
      const original = settings.resolveURL.bind(settings);
      settings.resolveURL = (path) => {
        const joined = original(path);
        const resolved = joined.startsWith("siren://")
          ? fileStore.resolve(joined)
          : joined;
        console.info(
          `[platform] resolveURL ${path} -> ${joined.slice(0, 70)} -> ${resolved.slice(0, 46)}`,
        );
        return resolved;
      };
    }
    return next();
  },
);

// createInternalModel 之后插（internalModel 已建、渲染器实例已就绪，而
// generateShaders 首次绘制才跑）：流畅档走压缩 ASTC 直通，注入直 alpha 预乘与
// rawBottomUp 垂直坐标修正；高清/超清档 GPU 已将 ASTC 解码为标准 top-down 预乘
// RGBA8（PNG 会话亦同），不打补丁避免二次预乘或倒置
Live2DFactory.live2DModelMiddlewares.splice(
  Live2DFactory.live2DModelMiddlewares.indexOf(Live2DFactory.createInternalModel) +
    1,
  0,
  (context, next) => {
    const url = context.settings?.url;
    if (context.internalModel && typeof url === "string" && url.startsWith("siren://")) {
      const rest = url.slice("siren://".length);
      const sessionId = rest.slice(0, rest.indexOf("/"));
      const preset = getQualityPreset(getRenderQuality(), { isMobile: true });
      const useDirectAstc =
        !preset.astcDecodeToRgba && fileStore.hasAstcTextures(sessionId);
      if (useDirectAstc) {
        patchCubismRendererStraightAlpha(context.internalModel, {
          straightAlpha: true,
          rawBottomUp: fileStore.astcBlockOrder(sessionId) === "raw",
        });
      }
    }
    return next();
  },
);
