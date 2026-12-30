// 侧栏皮肤缩略图按视野懒加载（移动端）：
// 1) 优先读本地缩略图缓存（Directory.Cache/thumbs/<id>.img），无 Shizuku 离线也秒出；
// 2) 未命中且在线时，从游戏自带 AssetBundles/shipyardicon/<name>（20~60KB 小卡包）按需解码，
//    经离屏 Canvas 压成 ~15KB WebP 落本地缓存；
// 3) 限制并发 2 路 + 滑出视野未开始即取消排队，滑动不卡、不吃内存。

import { reactive } from "vue";
import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { isAstcFormat, decodeAstcRgba } from "../../scripts/extract/core/texture.js";
import { toU8 } from "../../scripts/extract/core/bytes.js";
import { readApkAsset, readFileBytes } from "./shizuku.js";

export const THUMB_DIR = "thumbs";

/** 响应式缩略图地址表：skinId -> blob URL（SkinTab 直接读取） */
export const thumbUrls = reactive(new Map());

let deviceRef = null;

const visibleIds = new Set();
let visibleOrder = [];
const altLookup = new Map();
const queue = [];
const queuedSet = new Set();
const inFlight = new Set();
const missingOffline = new Set();
const missingOnline = new Set();
let running = 0;
let bundleLoaderPromise = null;
let writeChain = Promise.resolve();
let errorLogCount = 0;

function blobFromBytes(bytes) {
  const type = bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : "image/webp";
  return new Blob([bytes], { type });
}

function isNative() {
  return Capacitor.isNativePlatform();
}

function b64ToU8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function u8ToB64(bytes) {
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

/** 按 painting / alt / 去 _asmr 后缀在游戏 shipyardicon 索引（热更优先 + APK 兜底）里匹配资源定位 */
export function resolveShipyardIconName(id, iconMap, alt = null) {
  if (!iconMap || !id) return null;
  const candidates = [id, alt, String(id).replace(/_asmr$/i, "")].filter(Boolean);
  for (const c of candidates) {
    const hit = iconMap.get(String(c).toLowerCase());
    if (hit) return hit;
  }
  return null;
}

function loadBundleModule() {
  if (!bundleLoaderPromise) {
    bundleLoaderPromise = import("../../scripts/extract/core/bundle.js");
  }
  return bundleLoaderPromise;
}

async function rgbaToWebpBytes(rgba, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx2d = canvas.getContext("2d");
  const imgData = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height);
  ctx2d.putImageData(imgData, 0, 0);
  const blob = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/webp", 0.82),
  );
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

async function readCachedThumb(id) {
  try {
    const { data } = await Filesystem.readFile({
      path: `${THUMB_DIR}/${id}.img`,
      directory: Directory.Cache,
    });
    if (data instanceof Blob) return data;
    return blobFromBytes(b64ToU8(data));
  } catch {
    return null;
  }
}

function saveCachedThumb(id, bytes) {
  writeChain = writeChain.then(async () => {
    try {
      await Filesystem.writeFile({
        path: `${THUMB_DIR}/${id}.img`,
        directory: Directory.Cache,
        data: u8ToB64(bytes),
        recursive: true,
      });
    } catch {}
  });
}

async function decodeShipyardIcon(target) {
  const bytes =
    target.source === "apk"
      ? await readApkAsset(target.apkPath, target.entryName)
      : await readFileBytes(target.path);
  const { loadBundleFromBytes } = await loadBundleModule();
  const bundle = await loadBundleFromBytes(bytes);
  const texInfo = bundle.byClass("Texture2D")[0];
  if (!texInfo) return null;
  const tex = texInfo.object;
  if (isAstcFormat(tex.textureFormat)) {
    const { width, height, rgba } = await decodeAstcRgba(tex, bundle.manager, { flip: true });
    return await rgbaToWebpBytes(rgba, width, height);
  }
  const exported = await bundle.manager.exportFile(texInfo, {
    type: "uint8Array",
    worker: false,
  });
  return toU8(exported.data.raw);
}

function enqueue(id) {
  if (thumbUrls.has(id) || inFlight.has(id) || queuedSet.has(id)) return;
  if (missingOnline.has(id)) return;
  if (!deviceRef && missingOffline.has(id)) return;
  queuedSet.add(id);
  queue.push(id);
  pump();
}

function pump() {
  if (running > 0) return;
  while (queue.length) {
    // 顺序出队：优先加载当前屏内靠前的卡片，划出视口即跳过
    const id = queue.shift();
    queuedSet.delete(id);
    if (!visibleIds.has(id) || thumbUrls.has(id) || inFlight.has(id)) continue;
    running++;
    inFlight.add(id);
    loadOne(id).finally(() => {
      inFlight.delete(id);
      running--;
      // 让出一次事件循环给滚动与点击交互，避免连续解码抢占主线程造成卡顿
      if (queue.length) setTimeout(pump, 0);
    });
    return;
  }
}

async function loadOne(id) {
  // 1) 先查本地小图缓存（离线可用）
  const cachedBlob = await readCachedThumb(id);
  if (cachedBlob) {
    thumbUrls.set(id, URL.createObjectURL(cachedBlob));
    return;
  }
  // 2) 未命中本地缓存：在线时从游戏自带 shipyardicon 按需解码并持久化
  const ctx = deviceRef;
  if (!ctx?.shipyardIcons) {
    missingOffline.add(id);
    return;
  }
  const target = resolveShipyardIconName(id, ctx.shipyardIcons, altLookup.get(id));
  if (!target) {
    missingOnline.add(id);
    return;
  }
  try {
    const imgBytes = await decodeShipyardIcon(target);
    if (!imgBytes?.length) {
      missingOnline.add(id);
      return;
    }
    const blob = blobFromBytes(imgBytes);
    thumbUrls.set(id, URL.createObjectURL(blob));
    saveCachedThumb(id, imgBytes);
  } catch (e) {
    missingOnline.add(id);
    if (errorLogCount < 5) {
      errorLogCount++;
      console.warn(`[thumb] 解码失败 ${id} (${target.entryName ?? target.path}):`, e);
    }
  }
}

/** 同步当前视口内卡片列表（顺序优先）：离开视口未开始的任务立即移出队列 */
export function setVisibleThumbs(items) {
  if (!isNative()) return;
  visibleIds.clear();
  visibleOrder = [];
  queue.length = 0;
  queuedSet.clear();
  for (const item of items ?? []) {
    const id = item?.id;
    if (!id || visibleIds.has(id)) continue;
    visibleIds.add(id);
    visibleOrder.push(id);
    if (item.alt) altLookup.set(id, item.alt);
  }
  for (const id of visibleOrder) enqueue(id);
}

/** 注入/更新设备上下文（manifest 同步完成后调用，并唤醒当前屏内之前离线跳过的小图） */
export function setThumbDeviceContext(ctx) {
  deviceRef = ctx ?? null;
  if (!isNative() || !deviceRef?.shipyardIcons) return;
  missingOffline.clear();
  for (const id of visibleOrder) enqueue(id);
}

/** 统计本地缩略图缓存数量与总字节数（供缓存管理展示） */
export async function getThumbCacheStats() {
  if (!isNative()) return { count: 0, size: 0 };
  try {
    const { files } = await Filesystem.readdir({
      path: THUMB_DIR,
      directory: Directory.Cache,
    });
    let count = 0;
    let size = 0;
    for (const f of files) {
      if (f.type === "file") {
        count++;
        size += Number(f.size) || 0;
      }
    }
    return { count, size };
  } catch {
    return { count: 0, size: 0 };
  }
}

/** 清空本地缩略图磁盘与内存 URL 缓存 */
export async function clearThumbCache() {
  for (const url of thumbUrls.values()) {
    URL.revokeObjectURL(url);
  }
  thumbUrls.clear();
  missingOffline.clear();
  missingOnline.clear();
  if (!isNative()) return;
  try {
    await Filesystem.rmdir({
      path: THUMB_DIR,
      directory: Directory.Cache,
      recursive: true,
    });
  } catch {}
}
