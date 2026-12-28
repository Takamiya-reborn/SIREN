// 碧蓝航线 L2D/Ani/静态立绘资源 adb 拉取器：设备 files/AssetBundles/{live2d,spinepainting,painting} -> .tmp/bundles/。
//
// 用法:
//     node scripts/pull_bundles.js <skin_id>...   # 按皮肤 id 拉取（Ani 皮肤经 hashes.csv 解析到 spinepainting/ 目录；
//                                                 # 静态立绘皮肤经 hashes-painting.csv 解析到 painting/ 目录）
//     ... --all                                   # 拉取全部 bundle（先预览总量，需确认）
//     ... --list [关键词]                         # 只列出远端 bundle（可按关键词过滤）
//     ... --index                                 # 只更新 .tmp/ 下的索引缓存
//     ... --cpk <名>...                           # 拉 originsource/cpk/ 下的解锁动画（unlock_<id>.cpk，
//                                                 # 不在 hashes 索引，本地缺失即拉）
//
// 选项:
//     --host [host:port] 先 adb connect（模拟器地址）
//     --serial ADDR   指定 adb -s 设备；多台不同设备时按报错列表中的 serial 指定（同一设备多路连接自动收敛）
//     --package PKG   手动指定游戏包名（默认从 pm list packages 里自动匹配 azurlane）
//     --dest DIR      bundle 落盘目录（默认 .tmp/bundles/）
//     --force         本地已存在也重拉（默认大小一致即跳过，可断点续传）
//
// 说明:
//     - 索引文件 hashes-live2d.csv / version-live2d.txt / hashes.csv / hashes-painting.csv 随任何拉取动作
//       一并更新到 .tmp/（--list 除外）；hashes.csv 是全类别总索引，spinepainting/ 前缀即 Ani（spine）皮肤名单；
//       hashes-painting.csv 是 painting/ 类别（静态立绘）的专属索引，hashes.csv 不含该前缀。
//     - --index 另将 gen_catalog 的数据表（sharecfgdata/ 分类）拉回 .tmp/bundles/sharecfgdata/，
//       供 gen_catalog.js 设备直解；拉取失败只警告不中止（gen_catalog 下一轮重跑补齐）。
//     - 其他资源类别（语音、家具等）同构清单换 --package 外的类别名不在本脚本范围，按 docs/azurlane.md 手动 pull 即可
//     - adb 命令统一走 scripts/adb/connect.js 连接层（设备发现、多端口同设备去重、serial 解析）
//     - 未指定 --serial 且设备列表为空时自动扫描常见模拟器端口（AVD/LDPlayer 5555-5559、
//       MuMu 7555/16384、Nox 62001/62025、逍遥 21503）并重查，模拟器开着即可直接跑

import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

import {
  ADB_PATH,
  adbRun,
  connectHost,
  resolveSerial as resolveDevice,
} from "./adb/connect.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const REMOTE_FILES_DIR = "files/AssetBundles/live2d";
// spinepainting/ 是 Ani（spine）皮肤 bundle 目录，与 live2d/ 平级；按名拉取经 hashes.csv 前缀解析
const REMOTE_SPINE_DIR = "files/AssetBundles/spinepainting";
// painting/ 是纯静态立绘类别（skin 未配 L2D/spine 交互的皮肤本体 + 动态皮肤的静态退化图）；
// <名> 裸名是摆放 prefab，<名>_tex/<名>_rw_tex 等是散件贴图包（9.8 起立绘按「散件装箱 +
// mesh 归位」存储，贴图包清单经依赖表闭包解析）；按名拉取经 hashes-painting.csv + dependencies 解析
const REMOTE_PAINTING_DIR = "files/AssetBundles/painting";
// paintingface/ 是立绘表情差分包（paintingface/<名>，每皮肤 5 张小脸图）
const REMOTE_FACE_DIR = "files/AssetBundles/paintingface";
// bg/ 是档案页背景（模板 bg 字段经 star_level_bg_<id> 映射）
const REMOTE_BG_DIR = "files/AssetBundles/bg";
const INDEX_FILES = [
  "hashes-live2d.csv",
  "version-live2d.txt",
  "hashes.csv",
  "hashes-painting.csv",
  "dependencies",
];
// --index 随索引拉回的数据表（sharecfgdata/ 分类，LuaJIT dump 格式，gen_catalog.js 直解用）；
// 逐表落 .tmp/bundles/sharecfgdata/<表名>，镜像设备目录布局
const REMOTE_SHARECFG_DIR = "files/AssetBundles/sharecfgdata";
const SHARECFG_TABLES = [
  "ship_skin_template",
  "ship_data_statistics",
  // 台词全文（profile.json 烘焙数据源；sharecfg 脚本侧同名文件是 __stream__ 偏移存根，
  // 全量条目只在设备 sharecfgdata 分类）
  "ship_skin_words",
];
// --index 另拉脚本侧主包 scripts64（加密的 luabuilds 容器，含 sharecfg/ 脚本侧表）；
// 设备端文件名无扩展名，正文 = Scipio.www 加密的 UnityFS（scripts64.js 解包）
const REMOTE_SCRIPTS64 = "files/AssetBundles/scripts64";
// originsource/ 是影片原始资产目录（CRI 容器，不经 AssetBundles 打包也无 hashes 索引）；
// cpk/ 下 unlock_<id>.cpk = 档案页获取词条的解锁演出（Sofdec1 加密，extract/cpk.js 解密）
const REMOTE_CPK_DIR = "originsource/cpk";

// ls -l 行：权限开头，倒数第 3/4 列附近是大小与日期；用日期 token 定位大小
const LSL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

/** 双形态配对展开：catalog 同条目的基底与 altPaintings 互为配套，任一侧被点名即整组拉取
 * （查看器形态开关要两侧产物都在，缺一侧切形态就得二次拉取）。大小写不敏感（bundle 名全小写）；
 * 名字不在 catalog（changeskin 覆盖层等）原样保留。返回 { ids, paired }，paired 是展开提示行。 */
export function expandDualFormIds(skinIds, catalog) {
  const byPainting = new Map();
  for (const e of catalog?.entries ?? []) {
    for (const name of [e.painting, ...(e.altPaintings ?? [])])
      byPainting.set(String(name).toLowerCase(), e);
  }
  const out = [];
  const paired = [];
  for (const id of skinIds) {
    const entry = byPainting.get(String(id).toLowerCase());
    const group =
      entry && entry.altPaintings?.length
        ? [entry.painting, ...entry.altPaintings]
        : null;
    if (!group) {
      out.push(id);
      continue;
    }
    paired.push(`${entry.painting} ↔ ${entry.altPaintings.join(", ")}`);
    for (const name of group) if (!out.includes(name)) out.push(name);
  }
  return { ids: out, paired };
}

// adb 命令经 Connect 层执行；失败按 CLI 语义直接退出
function adb(args, serial = null) {
  try {
    return adbRun(args, { serial });
  } catch (err) {
    die(err.message);
  }
}

// 从 `ls -l` 一行解析字节大小，解析失败返回 null
function remoteSize(lslLine) {
  const tokens = lslLine.split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    if (LSL_DATE.test(tokens[i]) && i >= 1) {
      return /^\d+$/.test(tokens[i - 1]) ? Number(tokens[i - 1]) : null;
    }
  }
  return null;
}

// 返回 [{name, size}]（size 可为 null）；`_hx` 后缀是 CN 审核和谐变体，默认不显示不拉取
function listRemoteBundles(serial, pkg, keyword) {
  const remote = `/sdcard/Android/data/${pkg}/${REMOTE_FILES_DIR}`;
  const out = adb(["shell", "ls", "-l", remote], serial);
  const bundles = [];
  for (const line of out.replace(/\r/g, "").split("\n")) {
    const name = line.trim().split(/\s+/).pop() ?? "";
    if (!name || name.startsWith("total")) continue;
    if (name.endsWith("_hx")) continue;
    if (keyword && !name.toLowerCase().includes(keyword.toLowerCase()))
      continue;
    bundles.push({ name, size: remoteSize(line) });
  }
  return bundles;
}

function detectPackage(serial, override) {
  if (override) return override;
  const out = adb(["shell", "pm", "list", "packages"], serial);
  const pkgs = out
    .replace(/\r/g, "")
    .split("\n")
    .filter(
      (ln) =>
        ln.startsWith("package:") && ln.toLowerCase().includes("azurlane"),
    )
    .map((ln) => ln.split(":", 2)[1]);
  if (!pkgs.length)
    die(
      "未在 pm list packages 中找到 azurlane 相关包名，请用 --package 手动指定",
    );
  if (pkgs.length > 1)
    die(`找到多个候选包名 [${pkgs.join(", ")}]，请用 --package 指定其一`);
  return pkgs[0];
}

function pullOne(remote, local, serial) {
  adb(["pull", remote, local], serial);
}

// hashes.csv 里 spinepainting/ 前缀的条目 -> Map<painting, size>；文件缺失返回空表。
// 条目含 _hx（和谐变体）与 _res/_asmr（依赖与伴生 bundle），按名拉取时原样放行，不在本层过滤。
function readSpineIndex(path) {
  const sizes = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^spinepainting\/([^,]+),(\d+)/);
      if (m) sizes.set(m[1], Number(m[2]));
    }
  } catch {}
  return sizes;
}

// hashes-painting.csv 全部条目 -> Map<名, size>（<名> 裸名 prefab + <名>_tex/<名>_rw_tex
// 等散件贴图包混在同一目录）；文件缺失返回空表。_hx 后缀和谐变体在拉取目标层被排除。
function readPaintingIndex(path) {
  const sizes = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^painting\/([^,]+),(\d+)/);
      if (m) sizes.set(m[1], Number(m[2]));
    }
  } catch {}
  return sizes;
}

// hashes.csv 里 paintingface/<名> 条目 -> Map<名, size>；文件缺失返回空表
// hashes.csv 里 bg/<名> 条目 -> Map<名, size>；文件缺失返回空表
function readBgIndex(path) {
  const sizes = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^bg\/([^,]+),(\d+)/);
      if (m) sizes.set(m[1], Number(m[2]));
    }
  } catch {}
  return sizes;
}

function readFaceIndex(path) {
  const sizes = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^paintingface\/([^,]+),(\d+)/);
      if (m) sizes.set(m[1], Number(m[2]));
    }
  } catch {}
  return sizes;
}

// 设备依赖表（.tmp/dependencies，CompatibilityAssetBundleManifest）：bundle 名 -> 依赖
// bundle 名数组。立绘散件贴图包清单从 `painting/<名>` 的依赖闭包取（painting/ 前缀项）。
// 文件缺失/解析失败返回空表（散件闭包退化为只拉 <名>_tex）。gen_catalog 也消费（目录落 parts）。
export async function readDependenciesManifest(tmp) {
  try {
    const { loadBundle } = await import("./extract/core/nodeIo.js");
    const bundle = await loadBundle(resolve(tmp, "dependencies"));
    const info = bundle.byClass("MonoBehaviour")[0];
    if (!info) return new Map();
    const tree = bundle.readTypetree(info);
    const out = new Map();
    for (let i = 0; i < (tree.m_Keys ?? []).length; i++)
      out.set(tree.m_Keys[i], tree.m_Values[i]?.m_Dependencies ?? []);
    return out;
  } catch (err) {
    console.error(
      `警告: 依赖表解析失败（${err.message}），立绘散件闭包退化为只拉 <名>_tex`,
    );
    return new Map();
  }
}

function syncIndex(serial, pkg, tmp) {
  for (const name of INDEX_FILES) {
    const local = resolve(tmp, name);
    // dependencies 在 AssetBundles 根（其余索引在 files/ 根）；任一索引拉取失败只
    // 警告不中止（旧客户端/缺失属正常态，绕过 adb() 的 die 语义直接走 adbRun）
    const remote =
      name === "dependencies"
        ? `/sdcard/Android/data/${pkg}/files/AssetBundles/${name}`
        : `/sdcard/Android/data/${pkg}/files/${name}`;
    try {
      adbRun(["pull", remote, local], { serial });
      console.log(`索引 ${name} -> ${local}`);
    } catch {
      console.error(`警告: 索引 ${name} 拉取失败（可能设备上不存在），跳过`);
    }
  }
}

// hashes.csv 里 sharecfgdata/ 前缀的条目 -> Map<表名, 大小>；文件缺失返回空表
function readSharecfgIndex(path) {
  const sizes = new Map();
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^sharecfgdata\/([^,]+),(\d+)/);
      if (m) sizes.set(m[1], Number(m[2]));
    }
  } catch {}
  return sizes;
}

// --index 数据表刷新：sharecfgdata/ 分类拉到 .tmp/bundles/sharecfgdata/<表名>，
// 大小与 hashes.csv 对账一致即跳过（与皮肤 bundle 同一缓存判据）；
// 单表失败只警告（设备缺该目录/旧客户端），gen_catalog.js 缺表时对应字段不落
function syncSharecfg(serial, pkg, tmp, dest) {
  const sizes = readSharecfgIndex(resolve(tmp, "hashes.csv"));
  mkdirSync(resolve(dest, "sharecfgdata"), { recursive: true });
  for (const name of SHARECFG_TABLES) {
    const local = resolve(dest, "sharecfgdata", name);
    const rsize = sizes.get(name) ?? null;
    if (existsSync(local) && rsize !== null && statSync(local).size === rsize) {
      console.log(
        `数据表 ${name} 已是最新（${(rsize / 1e6).toFixed(1)} MB），跳过`,
      );
      continue;
    }
    try {
      pullOne(
        `/sdcard/Android/data/${pkg}/${REMOTE_SHARECFG_DIR}/${name}`,
        local,
        serial,
      );
      console.log(
        `数据表 ${name} -> ${local} (${(statSync(local).size / 1e6).toFixed(1)} MB)`,
      );
    } catch {
      console.error(
        `警告: 数据表 ${name} 拉取失败，gen_catalog 对应字段不落（重跑补齐）`,
      );
    }
  }
}

// --index 脚本侧主包：files/AssetBundles/scripts64 -> .tmp/bundles/scripts64，
// 大小与 hashes.csv 的 scripts64 行对账一致即跳过；拉取失败只警告（烘焙层缺设备直解表时跳过烘焙）
function syncScripts64(serial, pkg, tmp, dest) {
  const local = resolve(dest, "scripts64");
  let rsize = null;
  try {
    const m = readFileSync(resolve(tmp, "hashes.csv"), "utf8")
      .split("\n")
      .find((line) => /^scripts64,/.test(line));
    if (m) rsize = Number(m.split(",")[1]);
  } catch {}
  if (existsSync(local) && rsize !== null && statSync(local).size === rsize) {
    console.log(`scripts64 已是最新（${(rsize / 1e6).toFixed(1)} MB），跳过`);
    return;
  }
  try {
    pullOne(`/sdcard/Android/data/${pkg}/${REMOTE_SCRIPTS64}`, local, serial);
    console.log(
      `scripts64 -> ${local} (${(statSync(local).size / 1e6).toFixed(1)} MB)`,
    );
  } catch {
    console.error(`警告: scripts64 拉取失败，烘焙层将缺设备直解数据源`);
  }
}

// 解析 CLI 参数；--list 无值时记空串（与有值/缺省三态区分）
function parseArgs(argv) {
  const args = {
    skinIds: [],
    cpk: [],
    all: false,
    list: null, // null=未给，''=裸 --list，字符串=带关键词
    index: false,
    host: null,
    serial: null,
    package: null,
    dest: resolve(ROOT, ".tmp", "bundles"),
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    switch (a) {
      case "--all":
        args.all = true;
        break;
      case "--list":
        if (next !== undefined && !next.startsWith("--")) args.list = argv[++i];
        else args.list = "";
        break;
      case "--index":
        args.index = true;
        break;
      case "--cpk":
        args.cpk.push(argv[++i]);
        break;
      case "--host":
        args.host = argv[++i];
        break;
      case "--serial":
        args.serial = argv[++i];
        break;
      case "--package":
        args.package = argv[++i];
        break;
      case "--dest":
        args.dest = argv[++i];
        break;
      case "--force":
        args.force = true;
        break;
      default:
        if (a.startsWith("--")) die(`未知参数: ${a}`);
        args.skinIds.push(a);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!existsSync(ADB_PATH)) die(`未找到 ${ADB_PATH}`);
  if (args.host) {
    const out = connectHost(args.host);
    if (out?.trim()) console.log(out.trim());
  }
  if (
    !args.skinIds.length && !args.cpk.length &&
    !args.all && args.list === null && !args.index
  ) {
    die("需要皮肤 id 或 --all / --list / --index / --cpk 之一");
  }

  let device;
  try {
    device = resolveDevice({
      serial: args.serial,
      host: args.host,
      scan: true,
    });
  } catch (err) {
    die(err.message);
  }
  if (device.converged)
    console.log(
      `多路连接收敛到 ${device.serial}（其余: ${device.others.join(", ")}）`,
    );
  const { serial } = device;
  const pkg = detectPackage(serial, args.package);
  console.log(`包名: ${pkg}`);

  // --cpk 专属路径：originsource/cpk/ 无 hashes 索引（本地缺失即拉，无大小对账），
  // 不做 AssetBundles 索引同步，拉完即走
  if (args.cpk.length) {
    mkdirSync(args.dest, { recursive: true });
    let ok = 0, fail = 0;
    for (const name of args.cpk) {
      const local = resolve(args.dest, name);
      if (!args.force && existsSync(local)) {
        console.log(`已缓存: ${name}`);
        continue;
      }
      try {
        pullOne(`/sdcard/Android/data/${pkg}/${REMOTE_CPK_DIR}/${name}`, local, serial);
        ok++;
        console.log(`拉取 ${name} (${(statSync(local).size / 1e6).toFixed(1)} MB)`);
      } catch {
        fail++;
        console.error(`失败 ${name}（设备侧不存在或无该文件）`);
      }
    }
    console.log(`完成: 拉取 ${ok}，失败 ${fail} -> ${args.dest}`);
    return;
  }

  const tmp = resolve(ROOT, ".tmp");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(args.dest, { recursive: true });

  // 索引刷新前置：显式按名拉取要靠 hashes.csv 解析 spinepainting 目录与远端大小
  syncIndex(serial, pkg, tmp);
  // --index 显式刷新；按名拉取/--all 也确保烘焙数据源在盘（缓存清空后单皮肤拉取若缺
  // scripts64/sharecfgdata，烘焙会降级跳过 l2d.json/profile.json，取景与词条面板全丢），
  // 对账一致即跳过，已是最新时零开销；裸 --list 查询保持轻量不补
  if (args.index || args.skinIds.length || args.all) {
    syncSharecfg(serial, pkg, tmp, args.dest);
    syncScripts64(serial, pkg, tmp, args.dest);
  }

  if (args.list !== null) {
    const bundles = listRemoteBundles(serial, pkg, args.list || null);
    for (const { name, size } of bundles) {
      console.log(
        size !== null
          ? `${String(size).padStart(12)}  ${name}`
          : `${"?".padStart(12)}  ${name}`,
      );
    }
    console.error(`-- 共 ${bundles.length} 个`);
    return;
  }

  if (!args.index) {
    // catalog（双形态展开与立绘背景包清单用）；缺失是正常态（各处按 null 降级）
    let catalog = null;
    try {
      catalog = JSON.parse(
        readFileSync(resolve(ROOT, "public", "catalog.json"), "utf8"),
      );
    } catch {}
    const bundles = listRemoteBundles(serial, pkg);
    const byName = new Map(bundles.map((b) => [b.name, b.size]));
    // spinepainting 名单来自本地 hashes.csv（syncIndex 已随历史拉取维护；首个 Ani 皮肤拉取前需先跑过一次 --index）
    const spineSizes = readSpineIndex(resolve(tmp, "hashes.csv"));
    const spineNames = new Set(spineSizes.keys());
    // 静态立绘名单来自本地 hashes-painting.csv（syncIndex 随拉取维护；首个立绘皮肤拉取前需先跑过一次 --index）
    const paintingSizes = readPaintingIndex(
      resolve(tmp, "hashes-painting.csv"),
    );
    const paintingTexNames = new Set(
      [...paintingSizes.keys()].filter((n) => n.endsWith("_tex")),
    );
    // 立绘散件闭包与表情差分名单：依赖表 + hashes.csv 的 paintingface/ 段
    const depManifest = await readDependenciesManifest(tmp);
    const faceSizes = readFaceIndex(resolve(tmp, "hashes.csv"));
    const bgSizes = readBgIndex(resolve(tmp, "hashes.csv"));
    let targets;
    if (args.all) {
      targets = [...byName.keys()].sort();
      const total = bundles.reduce((s, b) => s + (b.size ?? 0), 0);
      console.log(
        `远端共 ${targets.length} 个 bundle，合计 ${(total / 1e6).toFixed(1)} MB`,
      );
      if (total > 100e6) {
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        const answer = (await rl.question("确认全部拉取? [y/N] "))
          .trim()
          .toLowerCase();
        rl.close();
        if (answer !== "y") die("已取消");
      }
    } else {
      // 双形态配对展开：点名任一侧即整组拉取（catalog.json 的 altPaintings 配对；
      // 目录是设备侧生成本地产物，缺失是正常态，仅双形态不展开配对）
      if (!catalog)
        console.warn(
          "警告: catalog.json 未生成，双形态不展开配对（先跑 npm run update）",
        );
      const { ids, paired } = expandDualFormIds(args.skinIds, catalog);
      for (const line of paired) console.log(`双形态配对: ${line}（整组拉取）`);
      const missing = ids.filter(
        (n) =>
          !byName.has(n) &&
          !spineNames.has(n) &&
          !paintingTexNames.has(`${n}_tex`),
      );
      if (missing.length)
        die(`远端不存在: [${missing.join(", ")}]（用 --list 查看可用皮肤 id）`);
      targets = ids;
    }

    let ok = 0,
      fail = 0,
      skip = 0;
    for (const name of targets) {
      // 每个 job = [远端目录, 远端名, 本地名, 远端大小]；spinepainting 皮肤连带 _res 依赖对一起拉
      const jobs = [];
      // 动态皮肤带静态退化（catalog 条目 static 标记）：静态侧闭包与 img 条目同约定，
      // prefab 本地名 <名>_painting 避免与动态主包 <名> 撞名
      const entry = catalog?.entries?.find((e) => e.painting === name);
      const addStaticJobs = () => {
        if (entry?.static) {
          jobs.push([
            REMOTE_PAINTING_DIR,
            name,
            `${name}_painting`,
            paintingSizes.get(name) ?? null,
          ]);
          for (const part of entry.staticParts ?? []) {
            if (paintingSizes.has(part))
              jobs.push([
                REMOTE_PAINTING_DIR,
                part,
                part,
                paintingSizes.get(part) ?? null,
              ]);
          }
          if (faceSizes.has(name))
            jobs.push([
              REMOTE_FACE_DIR,
              name,
              `${name}_face`,
              faceSizes.get(name) ?? null,
            ]);
          const bgName = entry.bgBundle;
          if (bgName && bgSizes.has(bgName))
            jobs.push([REMOTE_BG_DIR, bgName, bgName, bgSizes.get(bgName) ?? null]);
          return;
        }
        // 双形态 alt 侧：没有自己的 catalog 条目（挂在基底条目 altPaintings 下），
        // 静态退化素材按设备索引数据驱动（painting/<名> 在索引即拉，每套动态形态各有
        // 一份退化立绘），散件与表情按依赖闭包解析（与纯静态分支同源）
        if (!paintingSizes.has(name)) return;
        jobs.push([
          REMOTE_PAINTING_DIR,
          name,
          `${name}_painting`,
          paintingSizes.get(name) ?? null,
        ]);
        const parts = (depManifest.get(`painting/${name}`) ?? []).filter(
          (dep) =>
            dep.startsWith("painting/") && paintingSizes.has(dep.slice(9)),
        );
        for (const part of parts)
          jobs.push([
            REMOTE_PAINTING_DIR,
            part.slice(9),
            part.slice(9),
            paintingSizes.get(part.slice(9)) ?? null,
          ]);
        if (faceSizes.has(name))
          jobs.push([
            REMOTE_FACE_DIR,
            name,
            `${name}_face`,
            faceSizes.get(name) ?? null,
          ]);
      };
      if (spineNames.has(name)) {
        addStaticJobs();
        const rsize = spineSizes.get(name) ?? null;
        if (!byName.has(name)) {
          jobs.push([REMOTE_SPINE_DIR, name, name, rsize]);
        } else {
          // 两栖皮肤：本地 <painting> 已被 l2d bundle 占用，spine 主 bundle 无处安放暂跳过
          // （_res 才是骨架数据所在，不受影响）；提取层拆分形态目录时再消解
          console.warn(
            `警告: ${name} 同时存在于 live2d 与 spinepainting，spine 主 bundle 跳过（_res 照拉）`,
          );
        }
        // _res 与设备索引对账：索引无此条目 = 设备侧已无此文件（9.8 重导出后骨架并入
        // 主包，旧结构 _res 不再存在）——本地残留会以旧格式毒化烘焙（extract 优先读
        // _res），按设备索引权威对账删除；索引有条目才派 _res 拉取 job（设备上没有时
        // 拉取必 404，盲派只会制造失败噪音）
        const resLocal = resolve(args.dest, `${name}_res`);
        if (!spineSizes.has(`${name}_res`)) {
          if (existsSync(resLocal)) {
            unlinkSync(resLocal);
            console.warn(
              `警告: 设备侧无 ${name}_res（骨架已并入主包），删除本地过期残留`,
            );
          }
        } else {
          jobs.push([
            REMOTE_SPINE_DIR,
            `${name}_res`,
            `${name}_res`,
            spineSizes.get(`${name}_res`) ?? null,
          ]);
        }
      } else if (!byName.has(name) && paintingTexNames.has(`${name}_tex`)) {
        // 纯静态立绘（散件闭包整组拉取）：prefab <名>_painting + 依赖表闭包里的 painting/
        // 贴图包（<名>_tex 必有；<名>_rw_tex 等散件层按闭包）+ 表情差分包 paintingface/<名>
        jobs.push([
          REMOTE_PAINTING_DIR,
          name,
          `${name}_painting`,
          paintingSizes.get(name) ?? null,
        ]);
        const parts = (depManifest.get(`painting/${name}`) ?? []).filter(
          (dep) =>
            dep.startsWith("painting/") && paintingSizes.has(dep.slice(9)),
        );
        for (const part of parts)
          jobs.push([
            REMOTE_PAINTING_DIR,
            part.slice(9),
            part.slice(9),
            paintingSizes.get(part.slice(9)) ?? null,
          ]);
        if (faceSizes.has(name))
          jobs.push([
            REMOTE_FACE_DIR,
            name,
            `${name}_face`,
            faceSizes.get(name) ?? null,
          ]);
        // 档案页背景（catalog 条目 bgBundle = star_level_bg_<模板 bg>；catalog 缺失跳过）
        const entry = catalog?.entries?.find((e) => e.painting === name);
        const bgName = entry?.bgBundle;
        if (bgName && bgSizes.has(bgName))
          jobs.push([
            REMOTE_BG_DIR,
            bgName,
            bgName,
            bgSizes.get(bgName) ?? null,
          ]);
      } else {
        addStaticJobs();
        jobs.push([REMOTE_FILES_DIR, name, name, byName.get(name) ?? null]);
      }
      let allCached = true;
      for (const [, , localName, rsize] of jobs) {
        const local = resolve(args.dest, localName);
        if (
          args.force ||
          !existsSync(local) ||
          (rsize !== null && statSync(local).size !== rsize)
        ) {
          allCached = false;
          break;
        }
      }
      if (allCached) {
        skip++;
        continue;
      }
      for (const [remoteDir, remoteName, localName, rsize] of jobs) {
        const local = resolve(args.dest, localName);
        if (
          !args.force &&
          existsSync(local) &&
          (rsize === null || statSync(local).size === rsize)
        ) {
          continue;
        }
        try {
          pullOne(
            `/sdcard/Android/data/${pkg}/${remoteDir}/${remoteName}`,
            local,
            serial,
          );
          ok++;
          console.log(
            `拉取 ${localName} <- ${remoteDir.split("/").pop()} (${(statSync(local).size / 1e6).toFixed(1)} MB)`,
          );
        } catch {
          fail++;
          console.error(`失败 ${name}（${remoteName}）`);
        }
      }
    }
    console.log(`完成: 拉取 ${ok}，跳过 ${skip}，失败 ${fail} -> ${args.dest}`);
  }
}

// CLI 入口守卫：被单测 import 时不执行 main（dev api.js 经子进程 spawn 不受影响）
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
