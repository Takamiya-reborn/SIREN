// dev server 的皮肤目录 API：/api/* 仅存在于本机 dev server（vite 默认绑 127.0.0.1）。
// 执行参数只接受目录（public/catalog.json，设备侧生成的本地产物）白名单内的 painting 名，
// 杜绝任意参数注入 adb/extract 命令行；目录缺失是正常态（首次使用尚未生成），各路由降级。

import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

import {
  queryDevices as queryAdbDevices,
  scanEmulatorPortsAsync,
} from "../adb/connect.js";
import { ROOT, scanModels } from "./models.js";

const BUNDLES_DIR = resolve(ROOT, ".tmp", "bundles");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");
const MODELS_DIR = resolve(ROOT, "models");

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
