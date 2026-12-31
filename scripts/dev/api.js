// dev server 的皮肤目录 API：/api/* 仅存在于本机 dev server（vite 默认绑 127.0.0.1）。
// 执行参数只接受目录（public/catalog.json，设备侧生成的本地产物）白名单内的 painting 名，
// 杜绝任意参数注入 adb/extract 命令行；目录缺失是正常态（首次使用尚未生成），各路由降级。

import { execFile, spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import {
  ADB_PATH,
  queryDevices as queryAdbDevices,
  scanEmulatorPortsAsync,
} from "../adb/connect.js";
import { ROOT, scanModels } from "./models.js";
import {
  ensureThumbStore,
  thumbGet,
  thumbGetMeta,
  thumbHashOf,
  thumbHas,
  thumbPrune,
  thumbPut,
  thumbSetHash,
  thumbSetMeta,
} from "./thumbStore.js";

const BUNDLES_DIR = resolve(ROOT, ".tmp", "bundles");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");
const MODELS_DIR = resolve(ROOT, "models");
const SHIPYARD_DIR = resolve(BUNDLES_DIR, "shipyardicon");
const REMOTE_SHIPYARD_DIR = "files/AssetBundles/shipyardicon";
const THUMB_CONCURRENCY = 2;

const PAINTING_RE = /^[a-z0-9_]+$/;
// 下拉菜单回传的设备号白名单形态（防注入；真伪由在线设备表校验）
const SERIAL_RE = /^[\w.:=-]+$/;
const ADB_TIMEOUT = 5000;
const PULL_TIMEOUT = 120_000;
const EXTRACT_TIMEOUT = 600_000;
const LOG_LIMIT = 200;

function json(res, code, body) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-cache");
  res.statusCode = code;
  res.end(JSON.stringify(body));
}

/** 目录条目状态分类：baked=已烘焙可加载 / cached=bundle 已拉未烘焙 / remote=需从设备拉取。 */
export function classifyState(bakedIds, painting, bundleExists) {
  if (bakedIds.has(painting)) return "baked";
  return bundleExists ? "cached" : "remote";
}

/**
 * painting 名 -> 目录条目（含形态判定）。双形态皮肤在目录里合并为单条目，
 * altPaintings 存其余形态的 bundle 名（基底恒为 l2d，alt 恒为 spine 侧），
 * 因此按 altPaintings 命中的名字也合法且必为 ani。
 */
export function resolveCatalogEntry(catalog, painting) {
  return (
    catalog?.entries?.find(
      (e) => e.painting === painting || e.altPaintings?.includes(painting),
    ) ?? null
  );
}

/** painting 名是否走 spinepainting 拉取路径：经 altPaintings 命中（spine 侧）或条目 l2d:false（纯 ani 基底）。双形态基底的 ani:true 只表示该皮肤有 spine 版，基底 bundle 名仍走 live2d。 */
export function isAniPainting(catalog, painting) {
  const entry = resolveCatalogEntry(catalog, painting);
  return entry ? entry.painting !== painting || entry.l2d === false : false;
}

/** painting 名是否纯静态立绘（img 条目；远端是 painting/<名>_tex，本地按 <名> 落盘）。 */
export function isImgPainting(catalog, painting) {
  const entry = resolveCatalogEntry(catalog, painting);
  return entry ? entry.img === true : false;
}

// img 条目的本地缓存名清单：prefab <名> + 散件包 parts（缺省回退 <名>_tex）
// img 条目的本地缓存名清单：prefab <名> + 散件包 parts + 档案页背景包（可缺）
// 返回 [{name, kind}]，kind 供远端大小查表分流（img=hashes-painting.csv / bg=hashes.csv）
function imgBundleNames(catalog, painting) {
  const entry = resolveCatalogEntry(catalog, painting);
  const parts = entry
    ? (entry.parts ?? entry.staticParts ?? [`${painting}_tex`])
    : [`${painting}_tex`];
  const names = [
    { name: `${painting}_painting`, kind: "img" },
    ...parts.map((name) => ({
      name,
      kind: "img",
    })),
  ];
  if (entry?.bgBundle) names.push({ name: entry.bgBundle, kind: "bg" });
  return names;
}

/** 待烘焙清单的 bundle 是否全部就绪（可跳过设备直接烘焙）。除存在性外还要与索引的
 * 远端大小一致——判据与 pull_bundles 的"大小一致即跳过"同源，否则设备侧重导过
 * （如 9.8 全量重导出）时本地旧包会以"在盘"名义混过烘焙（实测 aluomangshi_2 混版本，
 * parseSkel 头部即炸）。索引查不到远端大小时保守视为不就绪。
 * ani 特殊：9.8 重导出后骨架并入主包（单主包结构），_res 是旧结构依赖对——本地 _res
 * 必须与设备索引对账，索引无此条目而本地存在 = 设备侧已删除的过期残留（会毒化烘焙，
 * extract 优先读 _res），判不就绪交给拉取链清理。
 * img 特殊：散件闭包整组对账（prefab <名> + parts 各散件包，本地/远端同名），缺一不就绪。
 * bundlesDir / remoteSizeOf 可注入（单测）。 */
export function bundlesReady(
  catalog,
  paintings,
  bundlesDir = BUNDLES_DIR,
  remoteSizeOf = bundleRemoteSize,
) {
  return paintings.every((painting) => {
    const kind = isImgPainting(catalog, painting)
      ? "img"
      : isAniPainting(catalog, painting)
        ? "ani"
        : "l2d";
    if (kind === "img") {
      return imgBundleNames(catalog, painting).every(({ name, kind: k }) => {
        const remote = remoteSizeOf(name, k);
        const local = join(bundlesDir, name);
        return (
          remote != null && existsSync(local) && statSync(local).size === remote
        );
      });
    }
    const local = join(bundlesDir, painting);
    const remoteMain = remoteSizeOf(painting, kind);
    if (
      remoteMain == null ||
      !existsSync(local) ||
      statSync(local).size !== remoteMain
    )
      return false;
    // 动态皮肤带静态退化（entry.static）：静态侧闭包一并就绪才算就绪
    // （烘焙链静态侧随主形态一次产出）
    const entry = resolveCatalogEntry(catalog, painting);
    if (entry?.static) {
      const staticOk = imgBundleNames(catalog, painting).every(
        ({ name, kind: k }) => {
          const remote = remoteSizeOf(name, k);
          const local = join(bundlesDir, name);
          return (
            remote != null && existsSync(local) && statSync(local).size === remote
          );
        },
      );
      if (!staticOk) return false;
    }
    if (kind !== "ani") return true;
    const remoteRes = remoteSizeOf(painting, "aniRes");
    const localRes = join(bundlesDir, `${painting}_res`);
    if (remoteRes != null)
      return existsSync(localRes) && statSync(localRes).size === remoteRes;
    return !existsSync(localRes);
  });
}

// 目录读取：缺失/坏文件一律返 null（首次使用尚未生成是正常态，由各路由降级）
function readCatalog() {
  try {
    return JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
  } catch {
    return null;
  }
}

// 端口扫描节流：最快 30s 扫一轮（connect 挂死端口单次最长 ADB_TIMEOUT，不节流会拖死每次查询）；
// 逐口 connect 的端口清单与扫描在 Connect 层 scanEmulatorPorts
let lastScanAt = 0;

// 设备查询走 Connect 连接层（含多端口同设备去重）。扫描不因已有设备在线而跳过：
// 第二台模拟器实例常在首台已在线后才启动（模拟器不向 adb server 自动登记，
// 只靠逐口 connect），漏扫会把多设备场景折叠成单设备。扫描走并发 + TCP 预探
// （死端口不等 adb 内部超时）。软失败：adb 不存在/超时一律空列表
// （没设备不是服务器错误）。
async function queryDevices() {
  if (Date.now() - lastScanAt > 30_000) {
    lastScanAt = Date.now();
    await scanEmulatorPortsAsync({ timeout: ADB_TIMEOUT });
  }
  return queryAdbDevices({ timeout: ADB_TIMEOUT });
}

// 设备表 memo（10s TTL）：queryDevices 每次都对在线设备逐个收身份 token（数条 adb 往返，
// 多设备时秒级），侧栏滚动连发的缩略图请求逐个全量探测既慢又压 adb server。
// 缩略图链专用；/api/device 与拉取链的在线校验仍走实时 queryDevices（弹层与执行前要新鲜表）
let devicesMemo = null; // { at, devices }

async function queryDevicesCached() {
  if (devicesMemo && Date.now() - devicesMemo.at < 10_000)
    return devicesMemo.devices;
  const devices = await queryDevices();
  devicesMemo = { at: Date.now(), devices };
  return devices;
}

// 在线校验按物理设备组判定：客户端持有的可能是组内任一端口（代表端口在两次扫描间
// 会漂移——mDNS/tls 条目与连接顺序都会影响 pickRepresentative），只比对代表 serial
// 会把在线设备误判成不在线
function isOnlineSerial(online, serial) {
  return online.some(
    (d) => d.serial === serial || d.ports?.includes(serial),
  );
}

// 单任务槽：同一时刻只跑一条"拉取 -> 烘焙"链，前端轮询 /api/job 展示进度。
let job = null;

/** bundle 索引里该 painting 的远端字节大小，查不到返回 null（pull 进度条退化为不定态）。
 * kind: "l2d"=hashes-live2d.csv / "ani"=hashes.csv 的 spinepainting 主包 / "aniRes"=Ani 的
 * _res 依赖对（骨架数据所在的大文件）/ "img"=hashes-painting.csv 的 painting/<名>
 * （painting 参数即索引名：prefab 裸名或 <名>_tex 等散件包名，本地同名落盘）/
 * "bg"=hashes.csv 的 bg/<名>（档案页背景包）。 */
// hashes.csv 行清单（bg 等多类别查询共用）
function readHashesLines() {
  try {
    return readFileSync(resolve(ROOT, ".tmp", "hashes.csv"), "utf8").split(
      "\n",
    );
  } catch {
    return [];
  }
}

function bundleRemoteSize(painting, kind = "l2d") {
  if (kind === "bg") {
    for (const line of readHashesLines()) {
      if ((line.split(",")[0] ?? "") === `bg/${painting}`) {
        return Number(line.split(",")[1]) || null;
      }
    }
    return null;
  }
  if (kind === "img") {
    try {
      const name = `painting/${painting}`;
      for (const line of readFileSync(
        resolve(ROOT, ".tmp", "hashes-painting.csv"),
        "utf8",
      ).split("\n")) {
        if ((line.split(",")[0] ?? "") === name) {
          return Number(line.split(",")[1]) || null;
        }
      }
    } catch {}
    return null;
  }
  for (const [file, prefix] of [
    ["hashes-live2d.csv", "live2d/"],
    ["hashes.csv", "spinepainting/"],
  ]) {
    try {
      const name = kind === "aniRes" ? `${painting}_res` : painting;
      for (const line of readFileSync(
        resolve(ROOT, ".tmp", file),
        "utf8",
      ).split("\n")) {
        if ((line.split(",")[0] ?? "") === prefix + name) {
          return Number(line.split(",")[1]) || null;
        }
      }
    } catch {}
  }
  return null;
}

// hashes.csv 里 shipyardicon/<名> 条目的远端字节大小，查不到返回 null（设备没下载过该
// dock 卡 = 该皮肤无缩略图可取，前端回占位块）
function shipyardIconSize(name) {
  for (const line of readHashesLines()) {
    if ((line.split(",")[0] ?? "") === `shipyardicon/${name}`) {
      return Number(line.split(",")[1]) || null;
    }
  }
  return null;
}

// 同条目的源 MD5（第 3 列）：预热哈希差分的对账依据——入库时记下产图所据的清单哈希，
// 后续轮发现设备侧哈希变了 = 游戏改图，只重产该张。查不到（APK 基础集档）返回 null。
// 查表按 hashes.csv 的 mtime 缓存（预热循环逐条目查询，不能每查一次读全文件），
// 索引刷新（mtime 变化）后自动重建
let iconHashMap = null;
let iconHashMapMtime = -1;
function shipyardIconHash(name) {
  const file = resolve(ROOT, ".tmp", "hashes.csv");
  let mtime = -1;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {}
  if (!iconHashMap || mtime !== iconHashMapMtime) {
    const map = new Map();
    try {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const parts = line.split(",");
        if (parts[0]?.startsWith("shipyardicon/"))
          map.set(parts[0].slice("shipyardicon/".length), parts[2] || null);
      }
    } catch {}
    iconHashMap = map;
    iconHashMapMtime = mtime;
  }
  return iconHashMap.get(name) ?? null;
}

// adb 异步执行（缩略图链路专用）：Connect 层的 adbRun 是 spawnSync 同步版，会阻塞
// dev server 主循环；侧栏滚动会连发多条缩略图请求，逐条 pull 不能卡住 HMR。
// binary: true 返回 Buffer（exec-out 二进制流），缺省回 UTF-8 文本
function adbAsync(args, { serial = null, timeout = ADB_TIMEOUT, binary = false } = {}) {
  const cmd = serial ? ["-s", serial, ...args] : [...args];
  return new Promise((resolveAdb, reject) => {
    execFile(
      ADB_PATH,
      cmd,
      { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: binary ? "buffer" : "utf8" },
      (err, stdout) => (err ? reject(err) : resolveAdb(binary ? stdout : String(stdout))),
    );
  });
}

// 缩略图链的设备选择：本机模拟器端口优先（127.0.0.1:*/emulator-*），非 TLS 的其它
// serial（USB 直连）次之，TLS/mDNS 远程设备殿后——远程走 Wi-Fi，单卡传输慢一个量级。
// 设备组的代表端口选取（pickRepresentative）按「无冒号优先」恰会把 TLS 条目排在前，
// 不能直接用 online[0]
function pickLocalSerial(online) {
  const all = online.flatMap((d) => [d.serial, ...(d.ports ?? [])]);
  return (
    all.find((s) => /^emulator-/.test(s) || /^127\.0\.0\.1:/.test(s)) ??
    all.find((s) => !s.includes("._adb-tls")) ??
    all[0] ??
    null
  );
}

// 游戏包名（pm list packages 过滤 azurlane）：查不到/多候选返回 null（缩略图降级 404）
async function detectGamePackage(serial) {
  try {
    const out = await adbAsync(["shell", "pm", "list", "packages"], { serial });
    const pkgs = out
      .replace(/\r/g, "")
      .split("\n")
      .filter(
        (ln) =>
          ln.startsWith("package:") && ln.toLowerCase().includes("azurlane"),
      )
      .map((ln) => ln.split(":", 2)[1]);
    return pkgs.length === 1 ? pkgs[0] : null;
  } catch {
    return null;
  }
}

// 包名与 APK 路径探测 memo（30s TTL，按 serial）：pm list packages + pm path 是两趟
// 百毫秒级 adb 往返，热更拉取与 APK 清单两条路径的每个 cache-miss 请求都跑一遍不值得；
// 包名/APK 路径只在重装时变，TTL 内复用
const pkgMemo = new Map(); // serial -> { pkg, apkPath, at }

async function detectGamePackageCached(serial) {
  const m = pkgMemo.get(serial);
  if (m && Date.now() - m.at < 30_000) return m.pkg;
  const pkg = await detectGamePackage(serial);
  if (!pkg) return null;
  const out = await adbAsync(["shell", "pm", "path", pkg], { serial });
  const apkPath = out
    .replace(/\r/g, "")
    .split("\n")
    .map((ln) => ln.replace(/^package:/, "").trim())
    .find(Boolean);
  pkgMemo.set(serial, { pkg, apkPath: apkPath ?? null, at: Date.now() });
  return pkg;
}

// shipyardicon 的 dock 卡按名匹配候选序（对齐移动端 resolveShipyardIconName）：
// 基底 painting -> 双形态 alt 侧 -> 去 _asmr 后缀
export function shipyardCandidates(entry, painting) {
  const names = [
    painting,
    ...(entry?.altPaintings ?? []),
    painting.replace(/_asmr$/i, ""),
  ];
  return [...new Set(names)];
}

/** dock 卡候选决断（热更档）：任一候选有磁盘缓存优先用缓存，否则取热更索引在册的
 * 第一个。都落空返回 null（调用方再按 APK 基础集补一轮）。cachedOf/sizeOf 可注入（单测）。 */
export function pickThumbCandidate(candidates, cachedOf, sizeOf) {
  return (
    candidates.find((n) => cachedOf(n)) ??
    candidates.find((n) => sizeOf(n) != null) ??
    null
  );
}

/** APK dock 卡清单行解析：`unzip -l` 输出提 `shipyardicon/<名>.ys` 条目名，
 * `_hx` 和谐变体不收录。目录条目（尾随 /）与空行跳过。 */
export function parseApkIconListing(text) {
  const names = new Set();
  for (const line of text.split("\n")) {
    const m = line.match(/shipyardicon\/(\S+)\.ys(?:\s|$)/);
    if (m && !m[1].endsWith("_hx")) names.add(m[1]);
  }
  return names;
}

// APK 内置 dock 卡基础集（assets/AssetBundles/shipyardicon/<名>.ys，装机自带 ~2600 条，
// 覆盖目录 97%+，当期 APK 后新上架的皮肤除外——那部分走热更目录档）。
// 清单按 APK 路径缓存磁盘（pm path 的随机段目录随重装即变，路径一致 = 同一安装），
// 内存再缓存一份跨请求复用。
const APK_ICON_INDEX = resolve(ROOT, ".tmp", "apk-icon-index.json");
let apkIconCache = null; // { apkPath, names:Set }
let apkIconBuilding = null; // 清单构建 in-flight 去重：并发首拉共享同一次 unzip -l

async function apkIconIndex(serial) {
  await detectGamePackageCached(serial);
  const { apkPath } = pkgMemo.get(serial) ?? {};
  if (!apkPath) return null;
  if (apkIconCache?.apkPath === apkPath) return apkIconCache;
  if (apkIconBuilding) return apkIconBuilding;
  apkIconBuilding = (async () => {
    try {
      const cached = JSON.parse(readFileSync(APK_ICON_INDEX, "utf8"));
      if (cached.apkPath === apkPath && Array.isArray(cached.names)) {
        apkIconCache = { apkPath, names: new Set(cached.names) };
        return apkIconCache;
      }
    } catch {}
    const listing = await adbAsync(
      [
        "shell",
        "unzip",
        "-l",
        apkPath,
        "assets/AssetBundles/shipyardicon/*",
      ],
      { serial },
    );
    apkIconCache = { apkPath, names: parseApkIconListing(listing) };
    try {
      mkdirSync(resolve(ROOT, ".tmp"), { recursive: true });
      writeFileSync(
        APK_ICON_INDEX,
        JSON.stringify({ apkPath, names: [...apkIconCache.names] }),
      );
    } catch {}
    return apkIconCache;
  })().finally(() => {
    apkIconBuilding = null;
  });
  return apkIconBuilding;
}

// APK 清单软失败：设备离线/unzip 缺失/清单拉取失败按无 APK 处理（热更档仍可用）
async function apkIconIndexSafe(serial) {
  try {
    return await apkIconIndex(serial);
  } catch {
    return null;
  }
}

// shipyardicon 小卡包 -> PNG 字节：ASTC 贴图解码为 RGBA 再编码；非 ASTC 走
// unityfs-js 导出管线（PNG 字节直出）。解码链整段跑在 worker 线程——bundle 解析 +
// ASTC 解码 + PNG 编码是同步 CPU 块（内核 wasm 首次初始化 ~256ms，每卡 ~60ms），
// 在主线程跑会把同一条事件循环上的舞台资产请求切碎（挂载期「初始化舞台」被拖慢）。
// worker 不可用时退回主线程解码，慢但不死
async function decodeShipyardPng(name) {
  try {
    return await thumbDecodeInWorker(name);
  } catch (err) {
    if (err?.workerBroken) throw err;
    return decodeShipyardPngInThread(name);
  }
}

async function decodeShipyardPngInThread(name) {
  const [{ loadBundle }, { isAstcFormat, decodeAstcRgba }, { encodePng }, { toU8 }] =
    await Promise.all([
      import("../extract/core/nodeIo.js"),
      import("../extract/core/texture.js"),
      import("../extract/core/png.js"),
      import("../extract/core/bytes.js"),
    ]);
  const bundle = await loadBundle(join(SHIPYARD_DIR, name));
  const info = bundle.byClass("Texture2D")[0];
  if (!info) return null;
  const tex = info.object;
  if (isAstcFormat(tex.textureFormat)) {
    const { width, height, rgba } = await decodeAstcRgba(tex, bundle.manager);
    return encodePng(rgba, width, height);
  }
  return toU8(
    (await bundle.manager.exportFile(info, { type: "uint8Array" })).data.raw,
  );
}

// 缩略图解码 worker（懒创建，单实例串行消费任务；崩溃后下次调用重建）
let thumbWorker = null;
let thumbWorkerSeq = 0;
const thumbWorkerJobs = new Map(); // id -> { resolve, reject }

function thumbDecodeInWorker(name) {
  if (!thumbWorker) {
    thumbWorker = new Worker(
      resolve(ROOT, "scripts", "dev", "thumbDecodeWorker.js"),
      {
        workerData: { shipyardDir: SHIPYARD_DIR },
        // worker 继承主进程 execArgv；--input-type 之类求值专用旗标对 worker 脚本是非法参数
        execArgv: process.execArgv.filter((a) => !a.startsWith("--input-type")),
      },
    );
    thumbWorker.on("message", ({ id, png, error }) => {
      const job = thumbWorkerJobs.get(id);
      if (!job) return;
      thumbWorkerJobs.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(png);
    });
    thumbWorker.on("error", (err) => {
      const jobs = [...thumbWorkerJobs.values()];
      thumbWorkerJobs.clear();
      thumbWorker = null;
      for (const job of jobs) job.reject(Object.assign(err, { workerBroken: true }));
    });
    thumbWorker.on("exit", () => {
      const jobs = [...thumbWorkerJobs.values()];
      thumbWorkerJobs.clear();
      thumbWorker = null;
      for (const job of jobs) job.reject(new Error("缩略图解码 worker 退出"));
    });
  }
  const id = ++thumbWorkerSeq;
  return new Promise((resolveJob, rejectJob) => {
    thumbWorkerJobs.set(id, { resolve: resolveJob, reject: rejectJob });
    thumbWorker.postMessage({ id, name });
  });
}

// 缩略图任务去重与并发闸：同名字只跑一次（并发请求共享同一个 Promise），
// 全局并发 2 路（与移动端同档），多余请求排队等空位
const thumbJobs = new Map();
let thumbRunning = 0;
const thumbWaiters = [];

export async function withThumbSlot(run) {
  if (thumbRunning >= THUMB_CONCURRENCY)
    await new Promise((wake) => thumbWaiters.push(wake));
  thumbRunning++;
  try {
    return await run();
  } finally {
    thumbRunning--;
    thumbWaiters.shift()?.();
  }
}

// 一张 dock 卡的完整生产链：拉取 -> 解码 -> PNG 入缩略图仓库（thumbStore.js 单 SQLite 文件）。
// 拉取两档：热更索引在册走 adb pull（本地在盘且大小与索引一致即跳过，按需下载过
// 的子集）；不在册走 APK 内置基础集 exec-out unzip -p 单条流式抽取（装机自带，
// 不依赖设备是否下载过）。两档都落空/设备离线/解码失败一律抛错（调用方 404 降级）
async function produceThumb(name) {
  const size = shipyardIconSize(name);
  const local = join(SHIPYARD_DIR, name);
  const ready =
    size != null && existsSync(local) && statSync(local).size === size;
  if (!ready) {
    const online = (await queryDevicesCached()).filter(
      (d) => d.state === "device",
    );
    if (!online.length) throw new Error("设备不在线");
    const serial = pickLocalSerial(online);
    mkdirSync(SHIPYARD_DIR, { recursive: true });
    if (size != null) {
      // 热更目录档：按大小对账拉取（与皮肤 bundle 同一缓存判据）
      const pkg = await detectGamePackageCached(serial);
      if (!pkg) throw new Error("未找到游戏包名");
      await adbAsync(
        [
          "pull",
          `/sdcard/Android/data/${pkg}/${REMOTE_SHIPYARD_DIR}/${name}`,
          local,
        ],
        { serial, timeout: PULL_TIMEOUT },
      );
    } else {
      // APK 基础集档：<名>.ys 单条流式抽取（exec-out 无 PTY，二进制干净）
      const apk = await apkIconIndex(serial);
      if (!apk?.names.has(name)) throw new Error("热更与 APK 均无该 dock 卡");
      const out = await adbAsync(
        [
          "exec-out",
          "unzip",
          "-p",
          apk.apkPath,
          `assets/AssetBundles/shipyardicon/${name}.ys`,
        ],
        { serial, timeout: PULL_TIMEOUT, binary: true },
      );
      writeFileSync(local, out);
    }
  }
  const png = await decodeShipyardPng(name);
  if (!png?.length) throw new Error("dock 卡解码失败");
  thumbPut(name, png, shipyardIconHash(name));
}

function servePng(res, png) {
  res.setHeader("Content-Type", "image/png");
  // 服务端有缩略图仓库（.tmp/thumbs.sqlite）兜底，浏览器缓存一小时：滚动回看不重发
  // 请求，游戏更新换图的最长陈旧窗口与 npm run update 的索引刷新节奏同量级
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.statusCode = 200;
  res.end(png);
}

/** dock 卡名字决断（/api/thumb 与预热共用）：热更档候选决断，缓存与热更都落空按 APK
 * 基础集补一轮（设备离线/清单失败按无 APK 处理）。返回要产的 dock 卡名，null = 两档都无 */
async function resolveThumbName(entry, painting) {
  await ensureThumbStore();
  const candidates = shipyardCandidates(entry, painting);
  const cachedOf = (n) => thumbHas(n);
  let name = pickThumbCandidate(candidates, cachedOf, shipyardIconSize);
  if (!name) {
    const online = (await queryDevicesCached()).filter(
      (d) => d.state === "device",
    );
    const apk = online.length
      ? await apkIconIndexSafe(pickLocalSerial(online))
      : null;
    if (apk) name = candidates.find((n) => apk.names.has(n));
  }
  return name;
}

/** 侧栏缩略图（GET /api/thumb?painting=）：游戏自带 shipyardicon/<名> dock 卡小包
 * 按需拉取解码，供未烘焙条目回退展示（已烘焙条目用模型实渲染 thumb，不经过这里）。
 * 拉取两档：热更目录（设备按需下载过的子集，hashes.csv 在册）→ APK 内置基础集
 *（装机自带，覆盖目录 97%+）。索引查不到与拉取解码失败一律 404，前端记入失败表
 * 回占位块，不是错误态。 */
async function handleThumb(req, res) {
  const query = new URLSearchParams(req.url.split("?")[1] ?? "");
  const painting = query.get("painting");
  if (!painting || !PAINTING_RE.test(painting)) {
    return json(res, 400, { error: `非法皮肤名: ${painting}` });
  }
  const catalog = readCatalog();
  // 白名单同 /api/extract 口径（含双形态 altPaintings）；目录缺失降级 404
  const entry = catalog ? resolveCatalogEntry(catalog, painting) : null;
  if (!entry) {
    return json(res, 404, { error: `皮肤不在目录中: ${painting}` });
  }
  const name = await resolveThumbName(entry, painting);
  if (!name) return json(res, 404, { error: "设备无该皮肤 dock 卡" });
  const cached = thumbGet(name);
  if (cached) return servePng(res, cached);
  if (!thumbJobs.has(name)) {
    thumbJobs.set(
      name,
      withThumbSlot(() => produceThumb(name)).finally(() =>
        thumbJobs.delete(name),
      ),
    );
  }
  try {
    await thumbJobs.get(name);
  } catch (err) {
    return json(res, 404, { error: `缩略图不可用: ${err.message}` });
  }
  return servePng(res, thumbGet(name));
}

// ---- 缩略图预热（空间换时间，设置面板「缩略图预热」开关控制）：后台把全量目录的
// dock 卡一次性拉取解码入缩略图仓库（.tmp/thumbs.sqlite 单文件），之后侧栏滚动与刷新
// 全走仓库直出，不再随浏览深入逐张打 adb 拉取 + ASTC 解码链。代价是磁盘（每卡 PNG
// 几百 KB，全目录千余张 ≈ 数百 MB）与一次后台 CPU，换滚动零按需生产。
// 任务串行走 withThumbSlot 同一并发闸（与按需请求互让，不抢舞台资产请求的带宽）；
// /api/thumb?start=1 幂等触发，运行中重复调用只回进度不重开。

const thumbWarm = { running: false, total: 0, done: 0, failed: 0 };

async function runThumbWarm() {
  const catalog = readCatalog();
  const entries = catalog?.entries ?? [];
  if (!entries.length) return;
  await ensureThumbStore();
  // 像 catalog 一样的自动维护（保守语义，图标基本只增不改）：版本变化只记账打日志，
  // 不清库——预热按"缺才产"补差量，新皮肤当期补齐；孤儿清理剔除目录重生成后移除的
  // 条目。怀疑个别图标换图时用 npm run clear 全清重录。legacy 降级时两步 no-op。
  const version = catalog.version ?? "";
  const stored = thumbGetMeta("version");
  if (stored !== version) {
    if (stored != null)
      console.info(`[thumb-warm] 游戏版本变更 ${stored} → ${version}，按需补差量`);
    thumbSetMeta("version", version);
  }
  thumbPrune(
    entries.flatMap((entry) => shipyardCandidates(entry, entry.painting)),
  );
  const cachedOf = (n) => thumbHas(n);
  // 待产/重产清单按预演口径先数一遍（resolveThumbName 需要设备在线，离线时按候选全未缓存计）。
  // 哈希差分：已入库且热更档在册的条目对账源 MD5——旧条目无记账先回填（不产图），
  // 哈希与清单不一致 = 游戏改图，计入 total 随本轮重产；APK 基础集档无哈希不参与差分
  const candidatesOf = (entry) => shipyardCandidates(entry, entry.painting);
  const rehash = [];
  thumbWarm.total = 0;
  for (const entry of entries) {
    const cachedName = candidatesOf(entry).find(cachedOf);
    if (!cachedName) {
      thumbWarm.total++;
      continue;
    }
    const idx = shipyardIconHash(cachedName);
    const stored = thumbHashOf(cachedName);
    if (idx == null) continue;
    if (stored == null) rehash.push([cachedName, idx]);
    else if (idx !== stored) thumbWarm.total++;
  }
  thumbWarm.done = 0;
  thumbWarm.failed = 0;
  thumbWarm.running = true;
  try {
    for (const [n, h] of rehash) thumbSetHash(n, h);
    for (const entry of entries) {
      const cachedName = candidatesOf(entry).find(cachedOf);
      if (cachedName) {
        const idx = shipyardIconHash(cachedName);
        if (idx == null || idx === thumbHashOf(cachedName)) continue;
        console.info(`[thumb-warm] ${cachedName} 图标变更，重产`);
        try {
          await withThumbSlot(() => produceThumb(cachedName));
        } catch (err) {
          thumbWarm.failed++;
          console.warn(`[thumb-warm] ${cachedName} 重产失败: ${err.message}`);
        }
        thumbWarm.done++;
        continue;
      }
      const name = await resolveThumbName(entry, entry.painting);
      if (!name) {
        thumbWarm.failed++;
      } else {
        try {
          await withThumbSlot(() => produceThumb(name));
        } catch (err) {
          thumbWarm.failed++;
          console.warn(`[thumb-warm] ${name} 产图失败: ${err.message}`);
        }
      }
      thumbWarm.done++;
    }
  } finally {
    thumbWarm.running = false;
    // 空轮（差分全绿零工作量）不打日志：2 分钟一轮的常态检查不该刷屏
    if (thumbWarm.done > 0 || thumbWarm.failed > 0)
      console.info(
        `[thumb-warm] 完成：${thumbWarm.done}/${thumbWarm.total} 已在盘，失败 ${thumbWarm.failed}`,
      );
  }
}

function startThumbWarm() {
  if (thumbWarm.running) return;
  runThumbWarm().catch((err) => {
    thumbWarm.running = false;
    console.error("[thumb-warm] 预热任务异常终止", err);
  });
}

/** 跑一条子进程步骤，stdout/stderr 按行进 push（环形截断），onLine 额外解析 stdout 行（进度提取），失败 reject 带 stderr 尾部。 */
function runStep(args, timeout, push, onLine = null) {
  return new Promise((resolveStep, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      windowsHide: true,
    });
    const errLines = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    const wire = (stream, sink) => {
      stream.setEncoding("utf8");
      let buf = "";
      stream.on("data", (chunk) => {
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) if (line.trim()) sink(line);
      });
      stream.on("end", () => {
        if (buf.trim()) sink(buf);
      });
    };
    wire(child.stdout, (line) => {
      push(line);
      onLine?.(line);
    });
    wire(child.stderr, (line) => {
      push(line);
      errLines.push(line);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut)
        return reject(
          new Error(`${args[1]} 超时（>${timeout / 1000}s），已终止`),
        );
      if (code !== 0) {
        const tail = errLines.slice(-3).join("\n").trim() || "无输出";
        return reject(
          new Error(`${args[1]} 失败（退出码 ${code}）：\n${tail}`),
        );
      }
      resolveStep();
    });
  });
}

/** 一次拉取任务的 painting 列表：双形态条目（altPaintings 非空）基底与 alt 一次拉全，去重并跳过已烘焙的侧。 */
export function pullPaintings(entry, bakedIds) {
  const names = [entry.painting, ...(entry.altPaintings ?? [])];
  return names.filter(
    (name, i) => names.indexOf(name) === i && !bakedIds.has(name),
  );
}

function startJob(paintings, catalog, serial = null) {
  const push = (line) => {
    job.log.push(line);
    if (job.log.length > LOG_LIMIT)
      job.log.splice(0, job.log.length - LOG_LIMIT);
  };
  // bundle 全部在盘时无需设备：跳过 pull 阶段直接烘焙（pull_bundles 无设备会 die，
  // 不能靠它内部的"已存在跳过"兜底）
  const ready = bundlesReady(catalog, paintings);
  job = {
    paintings,
    phase: ready ? "extract" : "pull",
    status: "running",
    log: [],
    error: null,
    startedAt: Date.now(),
    progress: ready
      ? { percent: 40, label: "解包烘焙" }
      : { percent: 2, label: "准备拉取" },
  };
  // pull 阶段进度：按本地 bundle 文件增长对比索引里的远端大小轮询（多 painting 求和）；
  // 任一大小查不到则不定态。Ani 皮肤盯 _res 依赖对（骨架数据所在的大文件，主 bundle 只有
  // 几 KB 的 UI 预制体）；img 皮肤盯散件闭包整组（prefab + parts + 背景包，逐包对账）
  const targets = paintings.flatMap((painting) => {
    if (isImgPainting(catalog, painting))
      return imgBundleNames(catalog, painting).map(({ name, kind }) => ({
        localPath: join(BUNDLES_DIR, name),
        remoteSize: bundleRemoteSize(name, kind),
      }));
    const kind = isAniPainting(catalog, painting) ? "ani" : "l2d";
    const out = [
      {
        localPath: join(
          BUNDLES_DIR,
          kind === "ani" ? `${painting}_res` : painting,
        ),
        remoteSize: bundleRemoteSize(
          painting,
          kind === "ani" ? "aniRes" : kind,
        ),
      },
    ];
    // 带静态退化的动态皮肤：静态侧闭包一并入进度对账
    const entry = resolveCatalogEntry(catalog, painting);
    if (entry?.static)
      out.push(
        ...imgBundleNames(catalog, painting).map(({ name, kind: k }) => ({
          localPath: join(BUNDLES_DIR, name),
          remoteSize: bundleRemoteSize(name, k),
        })),
      );
    return out;
  });
  const totalSize = targets.reduce((s, t) => s + (t.remoteSize ?? 0), 0);
  const sizeKnown = targets.every((t) => t.remoteSize);
  const poll = setInterval(() => {
    try {
      let size = 0;
      for (const t of targets) {
        try {
          size += statSync(t.localPath).size;
        } catch {}
      }
      job.progress =
        sizeKnown && totalSize
          ? {
              percent: 2 + Math.min(38, (38 * size) / totalSize),
              label: `拉取 bundle ${Math.min(100, Math.round((100 * size) / totalSize))}%`,
            }
          : { percent: null, label: "拉取 bundle" };
    } catch {
      job.progress = { percent: null, label: "拉取 bundle" };
    }
  }, 800);
  const stopPoll = () => clearInterval(poll);
  // pull_bundles 支持多 skin_id 一趟拉全（本地已存在且大小一致即跳过），烘焙逐条跑；
  // 指定设备时透传 --serial（多设备下拉菜单的选中项）；
  // 逐条烘焙：进度按 painting 均分切片，解包占 40-95%（pull 分支的拉取占前 40%）
  const extractAll = () =>
    paintings.reduce(
      (chain, painting, i) =>
        chain.then(() => {
          job.progress = {
            percent: 40 + Math.round((55 * i) / paintings.length),
            label: `解包烘焙 ${painting}`,
          };
          return runStep(
            ["scripts/extract.js", painting],
            EXTRACT_TIMEOUT,
            push,
            (line) => {
              const m = line.match(/^\[progress\] (\d+) (.+)$/);
              if (m)
                job.progress = {
                  percent:
                    40 +
                    Math.round(
                      (55 * (i + Number(m[1]) / 100)) / paintings.length,
                    ),
                  label: m[2],
                };
            },
          );
        }),
      Promise.resolve(),
    );

  // bundle 已全在盘：不跑 pull_bundles（无设备会 die），直接进烘焙
  if (ready) {
    push("bundle 全部在盘，跳过设备拉取");
    return extractAll()
      .then(() => {
        job.phase = "done";
        job.status = "done";
        job.progress = { percent: 100, label: "完成" };
      })
      .catch((err) => {
        job.status = "error";
        job.error = err.message;
      });
  }

  runStep(
    [
      "scripts/pull_bundles.js",
      ...(serial ? ["--serial", serial] : []),
      ...paintings,
    ],
    PULL_TIMEOUT,
    push,
  )
    .then(() => {
      stopPoll();
      job.phase = "extract";
      return extractAll();
    })
    .then(() => {
      stopPoll();
      job.phase = "done";
      job.status = "done";
      job.progress = { percent: 100, label: "完成" };
    })
    .catch((err) => {
      stopPoll();
      job.status = "error";
      job.error = err.message;
    });
}

/** 目录生成任务（首次使用/目录缺失时的 UI 入口）：pull_bundles --index（刷新索引并
 * 拉回数据表与 scripts64，需 adb 设备）→ gen_catalog.js（重排目录）。进度为不定态
 * 逐段换标签（两段耗时都以远端吞吐为主，无本地可对比的进度基准）；完成后前端重拉
 * /api/catalog 即得新目录（该路由每请求读盘，无缓存要失效）。 */
function startCatalogJob(serial = null) {
  const push = (line) => {
    job.log.push(line);
    if (job.log.length > LOG_LIMIT)
      job.log.splice(0, job.log.length - LOG_LIMIT);
  };
  job = {
    paintings: [],
    phase: "pull",
    status: "running",
    log: [],
    error: null,
    startedAt: Date.now(),
    progress: { percent: null, label: "刷新设备索引" },
  };
  const steps = [
    {
      args: [
        "scripts/pull_bundles.js",
        "--index",
        ...(serial ? ["--serial", serial] : []),
      ],
      label: "刷新设备索引",
    },
    { args: ["scripts/gen_catalog.js"], label: "生成目录" },
  ];
  steps
    .reduce(
      (chain, step) =>
        chain.then(() => {
          job.progress = { percent: null, label: step.label };
          return runStep(step.args, EXTRACT_TIMEOUT, push);
        }),
      Promise.resolve(),
    )
    .then(() => {
      job.phase = "done";
      job.status = "done";
      job.progress = { percent: 100, label: "完成" };
    })
    .catch((err) => {
      job.status = "error";
      job.error = err.message;
    });
}

export function catalogApi() {
  return {
    name: "catalog-api",
    configureServer(server) {
      server.middlewares.use("/api", async (req, res, next) => {
        const route = req.url.split("?")[0];
        if (route === "/catalog" && req.method === "GET") {
          const catalog = readCatalog();
          // 目录未生成：missing 标记给前端出「生成目录」引导，侧栏回退已烘焙清单
          if (!catalog)
            return json(res, 200, { version: "", entries: [], missing: true });
          const bakedIds = new Set(scanModels(MODELS_DIR).map((m) => m.id));
          const entries = catalog.entries.map((entry) => ({
            ...entry,
            state: classifyState(
              bakedIds,
              entry.painting,
              existsSync(join(BUNDLES_DIR, entry.painting)),
            ),
          }));
          return json(res, 200, { version: catalog.version, entries });
        }
        if (route === "/device" && req.method === "GET") {
          // painting 查询参数：顺带判定该皮肤的 bundle 是否全在盘——全在盘时烘焙无需
          // 设备，前端弹层据此放行确认按钮（needPull 缺省 true 保持要求设备的保守语义）
          const query = new URLSearchParams(req.url.split("?")[1] ?? "");
          const painting = query.get("painting");
          let needPull = true;
          if (painting) {
            const catalog = readCatalog();
            const entry = resolveCatalogEntry(catalog, painting);
            if (entry) {
              const bakedIds = new Set(scanModels(MODELS_DIR).map((m) => m.id));
              needPull = !bundlesReady(catalog, pullPaintings(entry, bakedIds));
            }
          }
          return json(res, 200, { devices: await queryDevices(), needPull });
        }
        if (route === "/thumb" && req.method === "GET") {
          return handleThumb(req, res);
        }
        if (route === "/thumb/warm" && req.method === "GET") {
          // start=1 幂等触发后台预热（运行中重复调用只回进度）；无 start 只读进度
          const query = new URLSearchParams(req.url.split("?")[1] ?? "");
          if (query.has("start")) startThumbWarm();
          return json(res, 200, thumbWarm);
        }
        if (route === "/job" && req.method === "GET") {
          return json(res, 200, job ?? { status: "idle" });
        }
        if (route === "/extract" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
          });
          return req.on("end", async () => {
            let painting;
            let serial;
            try {
              const data = JSON.parse(body);
              painting = data.painting;
              serial = data.serial;
            } catch {
              return json(res, 400, { error: "请求体不是合法 JSON" });
            }
            if (typeof painting !== "string" || !PAINTING_RE.test(painting)) {
              return json(res, 400, { error: `非法皮肤名: ${painting}` });
            }
            // 设备号双重白名单：形态校验 + 必须是当前在线设备的代表端口
            if (serial !== undefined) {
              if (typeof serial !== "string" || !SERIAL_RE.test(serial)) {
                return json(res, 400, { error: `非法设备号: ${serial}` });
              }
              const online = (await queryDevices()).filter(
                (d) => d.state === "device",
              );
              if (!isOnlineSerial(online, serial)) {
                return json(res, 400, { error: `设备不在线: ${serial}` });
              }
            }
            const catalog = readCatalog();
            if (!catalog)
              return json(res, 400, {
                error:
                  "皮肤目录未生成，请先在侧栏点「生成皮肤目录」（需 adb 设备）",
              });
            // 白名单含双形态条目的 altPaintings（spine 侧 bundle 名，形态开关按需拉取用）
            const entry = resolveCatalogEntry(catalog, painting);
            if (!entry) {
              return json(res, 400, { error: `皮肤不在目录中: ${painting}` });
            }
            const bakedIds = new Set(scanModels(MODELS_DIR).map((m) => m.id));
            // 双形态条目一次拉全（基底 + altPaintings，已烘焙的侧跳过），切形态不再二次提醒
            const paintings = pullPaintings(entry, bakedIds);
            if (!paintings.length)
              return json(res, 409, {
                error: "该皮肤已烘焙，直接点击加载即可",
              });
            if (job && job.status === "running")
              return json(res, 409, {
                error: "已有烘焙任务进行中，请稍候",
                job,
              });
            startJob(paintings, catalog, serial ?? null);
            return json(res, 200, { ok: true, job });
          });
        }
        if (route === "/catalog/generate" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
          });
          return req.on("end", async () => {
            let serial;
            try {
              const data = JSON.parse(body);
              serial = data.serial;
            } catch {
              return json(res, 400, { error: "请求体不是合法 JSON" });
            }
            if (serial !== undefined) {
              if (typeof serial !== "string" || !SERIAL_RE.test(serial)) {
                return json(res, 400, { error: `非法设备号: ${serial}` });
              }
              const online = (await queryDevices()).filter(
                (d) => d.state === "device",
              );
              if (!isOnlineSerial(online, serial)) {
                return json(res, 400, { error: `设备不在线: ${serial}` });
              }
            }
            if (job && job.status === "running")
              return json(res, 409, {
                error: "已有任务进行中，请稍候",
                job,
              });
            startCatalogJob(serial ?? null);
            return json(res, 200, { ok: true, job });
          });
        }
        return next();
      });
    },
  };
}
