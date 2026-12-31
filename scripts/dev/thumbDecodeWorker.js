// 缩略图解码 worker（api.js 懒创建）：unityfs bundle 解析 + ASTC 解码 + PNG 编码。
// 消息协议：入 {id, name} -> 出 {id, png:Uint8Array} 或 {id, error}；
// shipyardDir 由 workerData 注入，worker 内不感知 dev server 布局。
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const SHIPYARD_DIR = workerData.shipyardDir;

parentPort.on("message", async ({ id, name }) => {
  try {
    const [{ loadBundle }, { isAstcFormat, decodeAstcRgba }, { encodePng }, { toU8 }] =
      await Promise.all([
        import("../extract/core/nodeIo.js"),
        import("../extract/core/texture.js"),
        import("../extract/core/png.js"),
        import("../extract/core/bytes.js"),
      ]);
    const bundle = await loadBundle(join(SHIPYARD_DIR, name));
    const info = bundle.byClass("Texture2D")[0];
    if (!info) {
      parentPort.postMessage({ id, error: "bundle 无 Texture2D" });
      return;
    }
    const tex = info.object;
    let png;
    if (isAstcFormat(tex.textureFormat)) {
      const { width, height, rgba } = await decodeAstcRgba(tex, bundle.manager);
      png = encodePng(rgba, width, height);
    } else {
      png = toU8(
        (await bundle.manager.exportFile(info, { type: "uint8Array" })).data
          .raw,
      );
    }
    // 拷贝成独立 ArrayBuffer 再 transfer：Buffer 可能带池内偏移，直接转移会错位
    const bytes = new Uint8Array(png);
    parentPort.postMessage({ id, png: bytes }, [bytes.buffer]);
  } catch (err) {
    parentPort.postMessage({ id, error: err?.message ?? String(err) });
  }
});
