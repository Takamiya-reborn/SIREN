// 皮肤目录构建核心（纯函数）：模板列表 + 设备侧 bundle 名单 + 版本号 -> 目录对象。
// 模板列表有两个来源：Node 管线 gen_catalog.js 用设备 sharecfgdata 直解
// （templatesFromSharecfg），App 内目录重排（src/mobile/catalog.js）用随包 Lua 基线
// （templatesFromLuaText）。本模块禁止引入 node:*——会被打进 WebView 包。

import { readAllSkinTemplates } from "./lua/lua.js";

/** 皮肤名首字符归类：0 特殊符号、1 数字、2 字母、3 汉字（含假名）。 */
const nameClass = (ch) => {
  const c = ch.codePointAt(0);
  if (!c) return 0;
  if (c >= 0x30 && c <= 0x39) return 1;
  if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) return 2;
  // 仅表意文字（含扩展区）与假名归汉字组；其余如全角标点归符号
  if (
    (c >= 0x3400 && c <= 0x9fff) ||
    (c >= 0x3040 && c <= 0x30ff) ||
    c >= 0x20000
  )
    return 3;
  return 0;
};

/**
 * 皮肤名排序：按首字符类别分组，特殊符号 → 数字 → 字母 → 汉字；
 * 同组内符号/数字/字母按字典序（忽略大小写），汉字按 zh 拼音序。
 */
export function compareSkinNames(a, b) {
  const da = nameClass(a[0]);
  const db = nameClass(b[0]);
  if (da !== db) return da - db;
  if (da === 3) return a.localeCompare(b, "zh");
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return la < lb ? -1 : la > lb ? 1 : 0;
}

// hashes-live2d.csv（或全类别 hashes.csv 的 live2d/ 段）行格式 live2d/<名>,<大小>,<md5>
export function readBundleNames(text) {
  return text
    .split("\n")
    .map((line) => (line.split(",")[0] ?? "").replace(/^live2d\//, "").trim())
    .filter(Boolean);
}

// name_code.lua 条目行格式 pg.base.name_code[<id>] = { name = "舰名", ... }
const NAME_CODE_RE =
  /pg\.base\.name_code\[(\d+)\] = \{\s*name = "((?:[^"\\]|\\.)*)"/g;

/** 解析 {namecode:N} 占位符代换表（如弗莱彻级/雷级共用模板的舰名）；文本缺失返回空表。 */
export function readNameCodes(text) {
  const codes = new Map();
  if (!text) return codes;
  for (const [, id, name] of text.matchAll(NAME_CODE_RE)) {
    codes.set(id, name.replace(/\\(["\\])/g, "$1"));
  }
  return codes;
}

// 皮肤名中的运行时占位符（游戏按 name_code 表代换舰名），显示名落盘前代换；缺表保留原样
const NAMECODE_PH_RE = /\{namecode:(\d+)\}/g;

export function resolveNamecode(name, nameCodes) {
  return name.replace(NAMECODE_PH_RE, (ph, id) => nameCodes.get(id) ?? ph);
}

// ship_data_statistics.lua 条目行格式 _G.pg.base.ship_data_statistics[<id>] = { ... }
const STATISTICS_HEAD_RE = /_G\.pg\.base\.ship_data_statistics\[(\d+)\] = \{/g;

/** 解析舰船阵营（nationality）-> 按 ship_group 归并的查询表。
 *  statistics 键是 group*10+序号，同 group 各变体的 nationality 一致，取首见即可。 */
export function readCamps(text) {
  const matches = [...text.matchAll(STATISTICS_HEAD_RE)];
  const camps = new Map();
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const nat = text
      .slice(matches[i].index, end)
      .match(/\bnationality = (\d+)/);
    if (!nat) continue;
    const group = Math.floor(parseInt(matches[i][1]) / 10);
    if (!camps.has(group)) camps.set(group, parseInt(nat[1]));
  }
  return camps;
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

// Lua 基线文本（ship_skin_template 快照）-> 轻量模板列表（App 内目录重排路径）
export function templatesFromLuaText(text) {
  return readAllSkinTemplates(text);
}

/**
 * 纯函数：模板列表 + bundle 名集合 + 版本号 -> 目录对象。
 * templates 是 readAllSkinTemplates / templatesFromSharecfg 的产物（轻量字段列表）。
 * nameCodes 为 {namecode:N} 代换表；camps 为 ship_group -> 阵营(nationality) 表，查不到不落 camp 字段。
 * spinePaintings 是 hashes.csv 里 spinepainting/ 前缀的皮肤名单（Ani/spine 类），
 * 名单内条目落 ani: true；两栖皮肤（同时在 live2d 索引与 spine 名单）单条目兼落两种形态。
 * 仅 spine 存在的条目落 l2d: false；来自 live2d 索引的条目缺省即 l2d 形态。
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
) {
  const byPainting = new Map();
  for (const template of templates) {
    if (!template.painting) continue;
    const key = template.painting.toLowerCase();
    if (!byPainting.has(key)) byPainting.set(key, template);
  }

  const entries = [];
  const byName = new Map();
  const seen = new Set();
  const bundleSet = new Set(bundleNames);
  for (const painting of [...bundleNames, ...spinePaintings]) {
    if (painting.endsWith("_hx")) continue;
    // 两栖皮肤（两名单同 painting）合并为单条目；l2d 形态来自 live2d 索引收录
    if (seen.has(painting)) continue;
    seen.add(painting);
    const isSpine = spinePaintings.has(painting);
    let entry;
    let shipGroup;
    const template = byPainting.get(painting.toLowerCase());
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
    if (isSpine) entry.ani = true;
    if (!bundleSet.has(painting)) entry.l2d = false;
    // 换装形态开关配置按 painting 归档（双形态条目两侧各有 direction 序，合并时并入映射）
    if (template?.change_skin)
      entry.changeSkins = {
        [entry.painting.toLowerCase()]: template.change_skin,
      };
    if (entry.ship_group === undefined) delete entry.ship_group;
    if (shipGroup !== undefined && camps.has(shipGroup))
      entry.camp = camps.get(shipGroup);
    entry.name = resolveNamecode(entry.name, nameCodes);
    // 同名（同 ship_group）合并为单条目：形态标记照常落下，被并入的 painting 存 altPaintings
    const nameKey = `${entry.name}|${entry.ship_group ?? ""}`;
    const existing = byName.get(nameKey);
    if (existing) {
      existing.ani = existing.ani || entry.ani;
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

// hashes.csv 全类别总索引的 live2d/ 段 -> L2D bundle 名单（App 内目录重排走全类别
// 索引，桌面管线用类别过滤后的 hashes-live2d.csv 走 readBundleNames）。
export function parseLive2dNames(text) {
  const names = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^live2d\/([^,]+),/);
    if (m) names.push(m[1]);
  }
  return names;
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
