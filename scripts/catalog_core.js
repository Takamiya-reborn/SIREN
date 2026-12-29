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

// 设备直解语义的 Lua 文本版（App 内目录重排路径）：statistics 是「阵营/舰名/舰种/dock 判据」
// 四用的同一数据源，decodeSharecfg 二进制路径见各 *FromSharecfg。
// 解析策略同 readCamps：条目头切块，块内正则取字段。字符串值需反转义（\" 与 \\）。

/** 解析舰名（name）-> 按 ship_group 归并的查询表。语义与 charactersFromSharecfg 对齐：
 *  同组多条取基础条目（id % 10 === 1），无基础条目取首见；无名条目跳过。 */
export function readCharacters(text) {
  const matches = [...text.matchAll(STATISTICS_HEAD_RE)];
  const characters = new Map();
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const name = text
      .slice(matches[i].index, end)
      .match(/\bname = "((?:[^"\\]|\\.)*)"/);
    if (!name) continue;
    const id = parseInt(matches[i][1]);
    const group = Math.floor(id / 10);
    if (id % 10 === 1 || !characters.has(group))
      characters.set(group, name[1].replace(/\\(["\\])/g, "$1"));
  }
  return characters;
}

/** 解析舰种（type 码）-> 按 ship_group 归并的查询表。语义与 typesFromSharecfg 对齐：
 *  同组多条取基础条目（id % 10 === 1），无基础条目取首见；无 type 条目跳过。
 *  \b 保证不误配 _type 后缀字段（assault_type 等是单词字符相连，无词边界）。 */
export function readTypes(text) {
  const matches = [...text.matchAll(STATISTICS_HEAD_RE)];
  const types = new Map();
  for (let i = 0; i < matches.length; i++) {
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const type = text.slice(matches[i].index, end).match(/\btype = (\d+)/);
    if (!type) continue;
    const id = parseInt(matches[i][1]);
    const group = Math.floor(id / 10);
    if (id % 10 === 1 || !types.has(group)) types.set(group, parseInt(type[1]));
  }
  return types;
}

/** 解析舰船 group 全集（dock 可停靠判据）。语义与 dockGroupsFromSharecfg 对齐：
 *  statistics 在册条目的 group 全集，NPC 立绘/CG 用图/老版本遗留模板的 group 不在其中。 */
export function readDockGroups(text) {
  const groups = new Set();
  for (const [, id] of text.matchAll(STATISTICS_HEAD_RE))
    groups.add(Math.floor(parseInt(id) / 10));
  return groups;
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
      shop_id: entry.shop_id ? Number(entry.shop_id) || 0 : 0,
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

// 设备直解：decodeSharecfg 产物 -> group -> 舰船 group 全集（dock 可停靠判据）。NPC 立绘/CG 用图/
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

// Lua 基线文本（ship_skin_template 快照）-> 轻量模板列表（App 内目录重排路径）
export function templatesFromLuaText(text) {
  return readAllSkinTemplates(text);
}

// 占位/特殊条目名形态：全问号（含全角与空格）、十六进制码名、乱块名
export function isPlaceholderName(name) {
  return (
    /^[？\s？]+$/.test(name) ||
    /^[0-9A-F]{10,}$/i.test(name) ||
    /[▅▊▇■]/.test(name)
  );
}

/**
 * 纯函数：模板列表 + bundle 名集合 + 版本号 -> 目录对象。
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
      if (template.shop_id > 0) entry.shop_id = template.shop_id;
      if (template.skin_type === -1) entry.default_skin = true;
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
      const shopId = Math.max(existing.shop_id ?? 0, entry.shop_id ?? 0);
      if (shopId > 0) existing.shop_id = shopId;
      if (!entry.default_skin) delete existing.default_skin;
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
