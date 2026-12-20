// 皮肤目录生成：ship_skin_template 与 hashes-live2d.csv（L2D）+ hashes.csv 的
// spinepainting/ 名单（Ani）+ hashes-painting.csv 的 <名>_tex 名单（静态立绘）取交集 -> public/catalog.json
// （显示名 -> bundle 名映射，设备侧生成的本地产物，不入库；供前端目录列表与拉取白名单使用）。
//
// 用法:
//     node scripts/gen_catalog.js
//
// 模板/阵营数据源（设备直解）:
//     .tmp/bundles/sharecfgdata/ship_skin_template + ship_data_statistics
//         设备 sharecfgdata bundle 二进制（pull_bundles.js --index 随索引刷新拉回），
//         经 lua/sharecfg.js 直解
// name_code.lua 代换表来自 scripts64 luabuilds 缓存渲染（lua/sources.js loadDeviceLuaTexts），
// 缺脚本包时占位符保留原样。
//
// 其余前置:
//     node scripts/pull_bundles.js --index     # .tmp/hashes-live2d.csv、.tmp/version-live2d.txt、.tmp/hashes.csv、.tmp/hashes-painting.csv
//
// 过滤判据是 painting 与设备侧 bundle 索引精确全等（skin_type 语义混杂不承担判别）；
// dock 判据 = 模板 ship_group 在 ship_data_statistics 在册（游戏换装 UI 锚定 dock 船只展示，
// NPC 立绘/CG 用图/老版本遗留模板的 group 不在 statistics，整层剔除；同 painting 的 NPC twin
// 与真身撞名时优先在册条目）；Ani 判据 = hashes.csv 的 spinepainting/ 名单（与 live2d 索引天然不相交）；
// 静态立绘判据 = hashes-painting.csv 的 <painting>_tex 贴图 bundle（专用索引，hashes.csv 不含 painting/ 前缀），
// 且只收录皮肤模板在册的 painting——painting/ 索引混有大量非皮肤资源（记忆立绘/NPC/_n/_rw），不收敛会灌爆目录。
// 游戏版本更新后通常经 scripts/update.js（npm run update）一键重跑全链路；单独重排目录时直接跑本脚本。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

import { compareSkinNames } from "./dev/models.js";
import { readDependenciesManifest } from "./pull_bundles.js";
import { loadDeviceLuaTexts } from "./lua/sources.js";
import { decodeSharecfg } from "./lua/sharecfg.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 设备 sharecfgdata bundle 缓存（pull_bundles.js --index 拉回，镜像设备目录布局）
const BUNDLE_TEMPLATE_PATH = resolve(
  ROOT,
  ".tmp",
  "bundles",
  "sharecfgdata",
  "ship_skin_template",
);
const BUNDLE_STATISTICS_PATH = resolve(
  ROOT,
  ".tmp",
  "bundles",
  "sharecfgdata",
  "ship_data_statistics",
);
const HASHES_PATH = resolve(ROOT, ".tmp", "hashes-live2d.csv");
const HASHES_ALL_PATH = resolve(ROOT, ".tmp", "hashes.csv");
const HASHES_PAINTING_PATH = resolve(ROOT, ".tmp", "hashes-painting.csv");
const VERSION_PATH = resolve(ROOT, ".tmp", "version-live2d.txt");
const CATALOG_PATH = resolve(ROOT, "public", "catalog.json");

function die(msg) {
  console.error(`错误: ${msg}`);
  process.exit(1);
}

// 占位/特殊条目名形态：全问号（含全角与空格）、十六进制码名、乱块名
export function isPlaceholderName(name) {
  return (
    /^[？\s？]+$/.test(name) ||
    /^[0-9A-F]{10,}$/i.test(name) ||
    /[▅▊▇■]/.test(name)
  );
}

// hashes-live2d.csv 行格式 live2d/<名>,<大小>,<md5>
function readBundleNames(path) {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => (line.split(",")[0] ?? "").replace(/^live2d\//, "").trim())
    .filter(Boolean);
}

// name_code.lua 条目行格式 pg.base.name_code[<id>] = { name = "舰名", ... }
const NAME_CODE_RE =
  /pg\.base\.name_code\[(\d+)\] = \{\s*name = "((?:[^"\\]|\\.)*)"/g;

/** 解析 {namecode:N} 占位符代换表（如弗莱彻级/雷级共用模板的舰名）；设备直解文本
 * （scripts64 luabuilds 渲染）缺失时返回空表，占位符保留原样。 */
function readNameCodes(deviceText = null) {
  if (!deviceText) return new Map();
  const codes = new Map();
  for (const [, id, name] of deviceText.matchAll(NAME_CODE_RE)) {
    codes.set(id, name.replace(/\\(["\\])/g, "$1"));
  }
  return codes;
}

// 皮肤名中的运行时占位符（游戏按 name_code 表代换舰名），显示名落盘前代换；缺表保留原样
const NAMECODE_PH_RE = /\{namecode:(\d+)\}/g;

function resolveNamecode(name, nameCodes) {
  return name.replace(NAMECODE_PH_RE, (ph, id) => nameCodes.get(id) ?? ph);
}

// 设备直解：decodeSharecfg 产物（id -> 表对象 Map，插入序 = 文件序）-> 与
// readAllSkinTemplates 同构的轻量模板列表；同名 painting 取首条的行为随之成立。
// change_skin 归一与 Lua 路径一致：对象且带 action 才保留 {action, index}，空串归 null。
export function templatesFromSharecfg(entries) {
  const templates = [];
  for (const [id, entry] of entries) {
    const changeSkin =
      entry.change_skin &&
      typeof entry.change_skin === "object" &&
      entry.change_skin.action
        ? {
            action: entry.change_skin.action,
            index: entry.change_skin.index,
          }
        : null;
    templates.push({
      id,
      name: entry.name,
      painting: entry.painting,
      ship_group: entry.ship_group,
      skin_type: entry.skin_type,
      bg: entry.bg,
      change_skin: changeSkin,
    });
  }
  return templates;
}

// 设备直解：decodeSharecfg 产物 -> group -> nationality 查询表（取首见，与 readCamps 同义）
export function campsFromSharecfg(entries) {
  const camps = new Map();
  for (const [id, entry] of entries) {
    if (entry.nationality === undefined || entry.nationality === null) continue;
    const group = Math.floor(id / 10);
    if (!camps.has(group)) camps.set(group, entry.nationality);
  }
  return camps;
}

// 设备直解：decodeSharecfg 产物 -> 舰船 group 全集（dock 可停靠判据）。NPC 立绘/CG 用图/
// 老版本遗留模板挂在 dock 永不出现的 group（900000+/990000+ 段），statistics 里一条都不在。
export function dockGroupsFromSharecfg(entries) {
  const groups = new Set();
  for (const [id] of entries) groups.add(Math.floor(id / 10));
  return groups;
}

// 设备直解：decodeSharecfg 产物 -> group -> 舰名（皮肤所属角色）。同组多条（基础/改造）取
// 基础条目（id % 10 === 1），无基础条目取首见。
export function charactersFromSharecfg(entries) {
  const characters = new Map();
  for (const [id, entry] of entries) {
    if (!entry.name) continue;
    const group = Math.floor(id / 10);
    const isBase = id % 10 === 1;
    if (isBase || !characters.has(group)) characters.set(group, entry.name);
  }
  return characters;
}

// 设备直解：decodeSharecfg 产物 -> group -> 舰种 type（ship_data_statistics 的 type 字段，
// 游戏 dock 舰种标签的数字码）。同组多条（基础/改造）取基础条目（id % 10 === 1），无基础条目取首见。
export function typesFromSharecfg(entries) {
  const types = new Map();
  for (const [id, entry] of entries) {
    if (entry.type === undefined || entry.type === null) continue;
    const group = Math.floor(id / 10);
    const isBase = id % 10 === 1;
    if (isBase || !types.has(group)) types.set(group, entry.type);
  }
  return types;
}

// 模板外 bundle 的派生显示名（大小写不敏感匹配后仍查不到的少数条目才走这里）：
// 先试原样、再剥 _数字，命中模板条目即借它的名字加（改造）后缀；全不命中回退 painting 本名。
function deriveName(painting, byPainting) {
  const candidates = [painting, painting.replace(/_\d+$/, "")];
  for (const candidate of new Set(candidates)) {
    const template = byPainting.get(candidate.toLowerCase());
    if (template?.name) {
      return { name: `${template.name}（改造）`, base: template };
    }
  }
  return { name: painting, base: null };
}

/**
 * 纯函数：轻量模板列表 + bundle 名集合 + 版本号 -> 目录对象。
 * templates 是 readAllSkinTemplates / templatesFromSharecfg 的产物（轻量字段列表）。
 * nameCodes 为 {namecode:N} 代换表；camps 为 ship_group -> 阵营(nationality) 表，查不到不落 camp 字段；
 * characters 为 ship_group -> 舰名（皮肤所属角色）表，查不到不落 character 字段（前端搜索与卡片标注用）；
 * types 为 ship_group -> 舰种 type 码（ship_data_statistics 的 type，前端按常量表映射舰种显示名），查不到不落 type 字段。
 * spinePaintings 是 hashes.csv 里 spinepainting/ 前缀的皮肤名单（Ani/spine 类），
 * 名单内条目落 ani: true；两栖皮肤（同时在 live2d 索引与 spine 名单）单条目兼落两种形态。
 * 仅 spine 存在的条目落 l2d: false；来自 live2d 索引的条目缺省即 l2d 形态。
 * imagePaintings 是 hashes-painting.csv 的 <名>_tex 名单（纯静态立绘类）：
 * 只收录皮肤模板在册的 painting（painting/ 索引混有大量非皮肤资源），且与 live2d/spine
 * 名单重合的条目跳过（动态皮肤的静态退化图不单独立目）；条目落 img: true + l2d: false。
 * imageParts 是 painting -> 散件贴图包名数组（设备依赖表闭包，如 ["2b_2_tex","2b_2_rw_tex"]），
 * 落条目 parts 字段（拉取与烘焙的散件清单；缺省回退 [<名>_tex]）。
 * dockGroups 是 ship_data_statistics 在册的舰船 group 全集（dock 可停靠判据）：换装 UI 锚定
 * dock 船只展示，NPC 立绘/CG 用图/老版本遗留模板的 group 不在 statistics，整层剔除；空集
 * （statistics bundle 缺席）时判据旁路，保持收录。同 painting 被多条模板共享（NPC 立绘 twin
 * 与真身同 painting）时，byPainting 优先取 statistics 在册条目——文件序首条可能是 NPC 模板
 * （旧 id 段先于新实装舰的追加条目），真身才携带 dock 舰名；无 twin 冲突仍取文件序首条。
 * 静态立绘条目不与动态条目撞名合并（同名条目形态开关按 ani 语义装配，img 侧不参与）。
 * 占位/特殊条目按名剔除（全问号、十六进制码、乱块名——NPC/暗影立绘/boss/未实装占位，
 * 游戏换装 UI 不展示）。900000+ 模板段不整体剔除：新阵营实装舰（晶环联盟等）与 META/
 * 飓风/联动的皮肤也编在该段，同 painting 与常规段由 byPainting 文件序去重。
 * _res/_asmr（依赖与伴生 bundle）在读取层剔除，_hx 在本层剔除。
 * _res/_asmr（依赖与伴生 bundle）在读取层剔除，_hx 在本层剔除。
 * 查找键统一小写（bundle 名全小写而模板 painting 可能含大写，如 Z46_2 / lafeiII_3）。
 * 同 painting 被多条模板共享时取文件序第一条（与 extract.js 的 readTemplateByPainting 运行时行为一致）。
 * 动态皮肤在游戏数据里是两条独立模板 + 两个独立 bundle（如 jianwu_2/jianwu_3），显示名相同：
 * 同名（同 ship_group）条目合并为单条目，形态靠 ani/l2d 标记区分，其余形态的 painting 落
 * altPaintings 数组（查看器据此提供形态开关）；合并取文件序首条为基底，live2d 索引先于
 * spine 名单遍历，故有 l2d 形态时基底必为 l2d bundle。
 * `_hx` 后缀 bundle 是 CN 审核用的和谐变体（客户端 HXSet.isHx() 时改拉），不收录，目录只保留非和谐版本。
 */
export function buildCatalog(
  templates,
  bundleNames,
  gameVersion,
  nameCodes = new Map(),
  camps = new Map(),
  spinePaintings = new Set(),
  imagePaintings = new Set(),
  imageParts = new Map(),
  characters = new Map(),
  dockGroups = new Set(),
  types = new Map(),
) {
  const byPainting = new Map();
  for (const template of templates) {
    if (!template.painting) continue;
    const key = template.painting.toLowerCase();
    const existing = byPainting.get(key);
    if (!existing) {
      byPainting.set(key, template);
      continue;
    }
    // 同 painting 双胞胎（NPC 立绘 twin 与真身）：statistics 在册条目优先，真身才携带 dock 舰名
    const resident = dockGroups.has(template.ship_group);
    const existingResident = dockGroups.has(existing.ship_group);
    if (resident && !existingResident) byPainting.set(key, template);
  }

  const entries = [];
  const byName = new Map();
  const seen = new Set();
  const bundleSet = new Set(bundleNames);
  // 静态立绘候选：模板在册且不与动态名单重合（动态皮肤的静态退化图不单独立目）
  const imageSet = new Set(
    [...imagePaintings].filter(
      (painting) =>
        !bundleSet.has(painting) &&
        !spinePaintings.has(painting) &&
        byPainting.has(painting.toLowerCase()),
    ),
  );
  for (const painting of [...bundleNames, ...spinePaintings, ...imageSet]) {
    if (painting.endsWith("_hx")) continue;
    // 两栖皮肤（两名单同 painting）合并为单条目；l2d 形态来自 live2d 索引收录
    if (seen.has(painting)) continue;
    seen.add(painting);
    const isSpine = spinePaintings.has(painting);
    const isImage = imageSet.has(painting);
    let entry;
    let shipGroup;
    const template = byPainting.get(painting.toLowerCase());
    // 占位/特殊条目按名剔除（NPC/暗影立绘/boss/未实装占位；游戏换装 UI 同语义）
    if (template && isPlaceholderName(template.name)) continue;
    if (template) {
      shipGroup = template.ship_group;
      entry = {
        painting,
        name: template.name || painting,
        ship_group: template.ship_group,
        skin_id: template.id,
      };
    } else {
      const derived = deriveName(painting, byPainting);
      shipGroup = derived.base?.ship_group;
      entry = { painting, name: derived.name, derived: true };
    }
    // dock 判据：statistics 不在册的 group 不收录（NPC 立绘/CG 用图/老版本遗留模板与
    // 查无模板的散件 bundle，游戏换装 UI 锚定 dock 船只展示，这些 group 永无 dock 船）；
    // 空集（statistics bundle 缺席）时判据旁路，保持收录
    if (
      dockGroups.size > 0 &&
      (shipGroup === undefined || !dockGroups.has(shipGroup))
    )
      continue;
    if (isSpine) entry.ani = true;
    if (isImage) {
      entry.img = true;
      const parts = imageParts.get(painting);
      entry.parts = parts?.length ? parts : [`${painting}_tex`];
    } else if (imagePaintings.has(painting)) {
      // 动态皮肤带静态退化：可选形态（默认仍动态，用户可手动切静态）
      entry.static = true;
      const parts = imageParts.get(painting);
      entry.staticParts = parts?.length ? parts : [`${painting}_tex`];
    }
    // 档案页背景（模板 bg 数值 id -> bg/star_level_bg_<id>，双锚点实证；映射本体在 C# 侧）
    if (template?.bg) entry.bgBundle = `star_level_bg_${template.bg}`;
    if (!bundleSet.has(painting)) entry.l2d = false;
    // 换装形态开关配置按 painting 归档（双形态条目两侧各有 direction 序，合并时并入映射）
    if (template?.change_skin)
      entry.changeSkins = {
        [entry.painting.toLowerCase()]: template.change_skin,
      };
    if (entry.ship_group === undefined) delete entry.ship_group;
    if (shipGroup !== undefined && camps.has(shipGroup))
      entry.camp = camps.get(shipGroup);
    // 皮肤所属角色（舰名）：搜索与卡片标注用，模板/派生借名都随 ship_group 命中
    if (shipGroup !== undefined && characters.get(shipGroup))
      entry.character = characters.get(shipGroup);
    // 舰种 type 码：随 ship_group 命中（前端 typeLabel 映射显示名，查不到不落字段）
    if (shipGroup !== undefined && types.has(shipGroup))
      entry.type = types.get(shipGroup);
    entry.name = resolveNamecode(entry.name, nameCodes);
    // 同名（同 ship_group）合并为单条目：形态标记照常落下，被并入的 painting 存 altPaintings。
    // 合并键按形态隔离：静态立绘不并入动态条目（形态开关/拉取路径按 ani 语义装配）
    const nameKey = `${entry.name}|${entry.ship_group ?? ""}|${entry.img ? "img" : "dyn"}`;
    const existing = byName.get(nameKey);
    if (existing) {
      existing.ani = existing.ani || entry.ani;
      existing.img = existing.img || entry.img;
      const l2dExists = (existing.l2d ?? true) || (entry.l2d ?? true);
      if (l2dExists) delete existing.l2d;
      else existing.l2d = false;
      if (entry.changeSkins)
        existing.changeSkins = {
          ...entry.changeSkins,
          ...existing.changeSkins,
        };
      existing.altPaintings ??= [];
      existing.altPaintings.push(entry.painting);
    } else {
      byName.set(nameKey, entry);
      entries.push(entry);
    }
  }
  entries.sort(
    (a, b) =>
      compareSkinNames(a.name, b.name) || a.painting.localeCompare(b.painting),
  );
  return gameVersion ? { version: gameVersion, entries } : { entries };
}

// hashes.csv 行格式 <目录>/<名>,<大小>,<md5>；取 spinepainting/ 前缀，
// 剔除 _res（骨架资源依赖对）与 _asmr（伴生语音 bundle），只留皮肤主 bundle。
export function parseSpinePaintings(text) {
  const paintings = new Set();
  for (const line of text.split("\n")) {
    const m = line.match(/^spinepainting\/([^,]+),/);
    if (!m) continue;
    const name = m[1];
    if (name.endsWith("_res") || name.endsWith("_asmr")) continue;
    paintings.add(name);
  }
  return paintings;
}

function readSpinePaintings(path) {
  if (!existsSync(path)) return new Set();
  return parseSpinePaintings(readFileSync(path, "utf8"));
}

// hashes-painting.csv 行格式 painting/<名>,<大小>,<md5>；取 <名>_tex（贴图 bundle），
// 剥 _tex 后缀只留皮肤 painting 名（裸名是摆放 prefab 不收录，_n/_rw 是非皮肤辅助资源自然漏过）
export function parseImagePaintings(text) {
  const paintings = new Set();
  for (const line of text.split("\n")) {
    const m = line.match(/^painting\/([^,]+_tex),/);
    if (!m) continue;
    paintings.add(m[1].replace(/_tex$/, ""));
  }
  return paintings;
}

function readImagePaintings(path) {
  if (!existsSync(path)) return new Set();
  return parseImagePaintings(readFileSync(path, "utf8"));
}

// 立绘散件包清单（设备依赖表闭包）：painting -> painting/ 前缀依赖（剥前缀）；
// 依赖表缺失返回空 Map（条目 parts 回退 [<名>_tex]，单层皮肤等价）
async function imagePartsFromManifest() {
  const manifest = await readDependenciesManifest(resolve(ROOT, ".tmp"));
  const parts = new Map();
  for (const [key, deps] of manifest) {
    if (!key.startsWith("painting/")) continue;
    const list = deps
      .filter((d) => d.startsWith("painting/") && !d.includes("_hx"))
      .map((d) => d.slice(9));
    if (list.length) parts.set(key.slice(9), list);
  }
  return parts;
}

async function main() {
  if (!existsSync(HASHES_PATH))
    die(`缺少 ${HASHES_PATH}，先跑 node scripts/pull_bundles.js --index`);
  // name_code 设备直解文本（scripts64 luabuilds 缓存渲染；无脚本包时为 null）
  let deviceTexts = null;
  try {
    deviceTexts = loadDeviceLuaTexts(ROOT);
  } catch {}
  // 数据源：设备 sharecfgdata bundle 直解（两个 bundle 成对使用：模板管显示名、statistics 管阵营）
  if (!existsSync(BUNDLE_TEMPLATE_PATH))
    die(
      `缺少设备 bundle ${BUNDLE_TEMPLATE_PATH}，先跑 node scripts/pull_bundles.js --index`,
    );
  let templates;
  let camps;
  let characters;
  let dockGroups;
  let types;
  try {
    templates = templatesFromSharecfg(
      decodeSharecfg(readFileSync(BUNDLE_TEMPLATE_PATH)),
    );
    // statistics 一次解码四用：nationality 管阵营、name 管舰名（皮肤所属角色）、
    // type 管舰种、group 全集管 dock 可停靠判据（NPC/CG/遗留模板剔除）
    const statistics = existsSync(BUNDLE_STATISTICS_PATH)
      ? decodeSharecfg(readFileSync(BUNDLE_STATISTICS_PATH))
      : null;
    camps = statistics ? campsFromSharecfg(statistics) : new Map();
    characters = statistics ? charactersFromSharecfg(statistics) : new Map();
    dockGroups = statistics ? dockGroupsFromSharecfg(statistics) : new Set();
    types = statistics ? typesFromSharecfg(statistics) : new Map();
    console.log(
      `数据源: 设备直解（模板 ${templates.length} 条，阵营 ${camps.size} 组，舰名 ${characters.size} 组，舰种 ${types.size} 组，dock ${dockGroups.size} 组）`,
    );
    if (!existsSync(BUNDLE_STATISTICS_PATH))
      console.warn(
        `警告: 缺 ${BUNDLE_STATISTICS_PATH}，阵营/角色/舰种字段本轮不落（跑 pull_bundles.js --index 补齐）`,
      );
  } catch (err) {
    die(
      `设备 bundle 解码失败（${err.message}），重跑 pull_bundles.js --index 后重试`,
    );
  }
  const version = existsSync(VERSION_PATH)
    ? readFileSync(VERSION_PATH, "utf8").trim()
    : undefined;
  if (!existsSync(HASHES_PAINTING_PATH))
    console.warn(
      `警告: 缺 ${HASHES_PAINTING_PATH}，静态立绘条目本轮不落（跑 pull_bundles.js --index 补齐）`,
    );
  const catalog = buildCatalog(
    templates,
    readBundleNames(HASHES_PATH),
    version,
    readNameCodes(deviceTexts?.nameCode ?? null),
    camps,
    readSpinePaintings(HASHES_ALL_PATH),
    readImagePaintings(HASHES_PAINTING_PATH),
    await imagePartsFromManifest(),
    characters,
    dockGroups,
    types,
  );
  writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2));
  console.log(
    `目录 ${catalog.entries.length} 条（版本 ${version ?? "未知"}）-> ${CATALOG_PATH}`,
  );
}

// 允许单测 import buildCatalog 而不触发落盘
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void main();
