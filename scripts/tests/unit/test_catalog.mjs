// 皮肤目录纯逻辑单测：Lua 模板轻量解析、设备直解转换、目录构建（交集/派生/撞名/排序）、状态分类。
// 全部合成配置，不依赖真实资产与设备。
import { suite } from "../helpers/suite.mjs";
import {
  buildCatalog,
  campsFromSharecfg,
  charactersFromSharecfg,
  parseImagePaintings,
  parseLive2dNames,
  parseSpinePaintings,
  readCamps,
  readCharacters,
  readDockGroups,
  readTypes,
  templatesFromSharecfg,
} from "../../catalog_core.js";
import {
  bundlesReady,
  classifyState,
  isAniPainting,
  isImgPainting,
  pullPaintings,
  resolveCatalogEntry,
} from "../../dev/api.js";
import { readAllSkinTemplates } from "../../lua/lua.js";
import { compareByNewest } from "../../../src/components/sidebar/useSkinFilters.js";

const { check, eq, section, finish } = suite("皮肤目录");

// 与游戏快照同构的最小模板片段（条目头行匹配 LUA_TEMPLATE_RE，字段用 \t 缩进）
const TEMPLATE_TEXT = [
  "_G.pg.base.ship_skin_template[201113] = {",
  '\tname = "圣宵之鬼的微醺",',
  '\tdesc = "带\\"转义\\"引号的文案",',
  '\tpainting = "aersasi_3",',
  "\tship_group = 80503,",
  "\tskin_type = 4,",
  "\tbg = 109101,",
  "\tid = 201113",
  "}",
  "_G.pg.base.ship_skin_template[300001] = {",
  '\tname = "首条",',
  '\tpainting = "shared_p",',
  "\tship_group = 30000,",
  "\tid = 300001",
  "}",
  "_G.pg.base.ship_skin_template[300002] = {",
  '\tname = "次条",',
  '\tpainting = "shared_p",',
  "\tship_group = 30000,",
  "\tid = 300002",
  "}",
  "_G.pg.base.ship_skin_template[400001] = {",
  '\tname = "基础名",',
  '\tpainting = "basis",',
  "\tship_group = 40000,",
  "\tid = 400001",
  "}",
  "_G.pg.base.ship_skin_template[400002] = {",
  '\tname = "同名",',
  '\tpainting = "dup_1",',
  "\tid = 400002",
  "}",
  "_G.pg.base.ship_skin_template[400003] = {",
  '\tname = "同名",',
  '\tpainting = "dup_2",',
  "\tid = 400003",
  "}",
  "_G.pg.base.ship_skin_template[500001] = {",
  '\tname = "无绘画皮肤",',
  '\tpainting = "",',
  "\tid = 500001",
  "}",
  "_G.pg.base.ship_skin_template[600001] = {",
  '\tname = "{namecode:6}",',
  '\tpainting = "ph_ship",',
  "\tship_group = 60000,",
  "\tid = 600001",
  "}",
  "_G.pg.base.ship_skin_template[700001] = {",
  '\tname = "大写皮肤",',
  '\tpainting = "PH_Upper_2",',
  "\tship_group = 70000,",
  "\tid = 700001",
  "}",
  "_G.pg.base.ship_skin_template[900001] = {",
  '\tname = "？？？",',
  '\tpainting = "special_p",',
  "\tship_group = 90000,",
  "\tid = 900001",
  "}",
].join("\n");

// 对齐 scripts/dev/models.js nameClass 的首字符类别（测试自足，不依赖私有实现）
function classOf(ch) {
  const c = ch.codePointAt(0);
  if (c >= 0x30 && c <= 0x39) return 1;
  if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) return 2;
  if (
    (c >= 0x3400 && c <= 0x9fff) ||
    (c >= 0x3040 && c <= 0x30ff) ||
    c >= 0x20000
  )
    return 3;
  return 0;
}

section("readAllSkinTemplates");
const templates = readAllSkinTemplates(TEMPLATE_TEXT);
eq("条目数", templates.length, 10);
eq("文件序首条 id", templates[0].id, 201113);
eq("name 字段", templates[0].name, "圣宵之鬼的微醺");
eq("bg 字段归一数值（0/缺省 = null）", templates[0].bg, 109101);
check("含转义引号条目正常解析不崩", templates[0].painting === "aersasi_3");
eq("空 painting 保留待过滤", templates[6].painting, "");

section("templatesFromSharecfg / campsFromSharecfg");
// 合成解码 Map（decodeSharecfg 产物形态：id -> 表对象，插入序 = 文件序）
const sharecfgMap = new Map([
  [
    201113,
    {
      name: "圣宵之鬼的微醺",
      painting: "aersasi_3",
      ship_group: 80503,
      skin_type: 4,
      change_skin: "",
    },
  ],
  [
    300001,
    {
      name: "首条",
      painting: "shared_p",
      ship_group: 30000,
      change_skin: { action: "changeBlack", index: 1, group: 30000 },
    },
  ],
  [300002, { name: "次条", painting: "shared_p", ship_group: 30000 }],
  [400001, { name: "无绘画皮肤", painting: "" }],
  [805031, { name: "阵营船A", nationality: 1 }],
  [800001, { name: "阵营船B", nationality: 3 }],
  [800002, { name: "阵营船C", nationality: 5 }],
  // 角色名同源表（ship_data_statistics）：先见改造条目（id%10!==1）后见基础条目，验基础优先
  [910012, { name: "改造船名" }],
  [910011, { name: "基础船名" }],
]);
const binTemplates = templatesFromSharecfg(sharecfgMap);
eq(
  "条目数与文件序",
  binTemplates.map((t) => t.id).join(","),
  "201113,300001,300002,400001,805031,800001,800002,910012,910011",
);
eq("change_skin 对象归一", binTemplates[1].change_skin, {
  action: "changeBlack",
  index: 1,
});
eq("change_skin 空串归 null", binTemplates[0].change_skin, null);
eq("缺字段条目 change_skin 归 null", binTemplates[3].change_skin, null);
const binCamps = campsFromSharecfg(sharecfgMap);
eq("阵营按 group 归并取首见", [...binCamps.keys()].join(","), "80503,80000");
eq("首见 nationality 生效", binCamps.get(80000), 3);
const binCharacters = charactersFromSharecfg(sharecfgMap);
eq("舰名按 group 归并", [...binCharacters.keys()].join(","), "20111,30000,40000,80503,80000,91001");
eq("基础条目（id%10===1）优先于首见改造条目", binCharacters.get(91001), "基础船名");
eq("单条目组取本名", binCharacters.get(80503), "阵营船A");
check(
  "转换产物与 Lua 路径同构可直接喂 buildCatalog",
  buildCatalog(binTemplates, ["aersasi_3"], undefined, new Map(), binCamps)
    .entries[0].camp === 1,
);

// statistics Lua 文本解析（App 内目录重排路径，readCamps 同款条目头切块）：
// 合成文本覆盖转义引号舰名、_type 后缀字段不误配、基础条目优先
section("statistics Lua 文本解析");
const STATS_TEXT = [
  "_G.pg.base.ship_data_statistics[920012] = {",
  '\tassault_type = 9,',
  '\tname = "改造\\"船\\"名",',
  '\tnationality = 7,',
  "\ttype = 2,",
  "}",
  "_G.pg.base.ship_data_statistics[920011] = {",
  '\tname = "基础船名",',
  "\ttype = 8,",
  "}",
  "_G.pg.base.ship_data_statistics[930001] = {",
  '\tname = "单条目船",',
  "}",
  "_G.pg.base.ship_data_statistics[940001] = {",
  '\tname = "含\\"转义\\"的舰名",',
  "\ttype = 6,",
  "}",
].join("\n");
eq("Lua 文本阵营解析", readCamps(STATS_TEXT).get(92001), 7);
eq(
  "Lua 文本舰名解析（基础条目优先于首见改造条目）",
  readCharacters(STATS_TEXT).get(92001),
  "基础船名",
);
eq("Lua 文本舰名转义引号反转义", readCharacters(STATS_TEXT).get(94000), '含"转义"的舰名');
eq("Lua 文本舰种解析（\\b 不误配 assault_type）", readTypes(STATS_TEXT).get(92001), 8);
eq("无 type 条目跳过", readTypes(STATS_TEXT).has(93000), false);
eq(
  "Lua 文本 dock 判据 group 全集",
  [...readDockGroups(STATS_TEXT)].join(","),
  "92001,93000,94000",
);

section("buildCatalog");
const bundles = [
  "aersasi_3",
  "shared_p",
  "basis_2",
  "z46_2",
  "dup_1",
  "dup_2",
  "ph_ship",
  "ph_upper_2",
];
const nameCodes = new Map([["6", "绫波"]]);
const camps = new Map([
  [80503, 1],
  [40000, 4],
  [30000, 2],
  [70000, 8],
]);
const catalog = buildCatalog(templates, bundles, "0.0.1605", nameCodes, camps);
eq("版本号透传", catalog.version, "0.0.1605");
const byPainting = Object.fromEntries(
  catalog.entries.map((e) => [e.painting, e]),
);
eq("交集条目全字段", byPainting.aersasi_3, {
  painting: "aersasi_3",
  name: "圣宵之鬼的微醺",
  ship_group: 80503,
  skin_id: 201113,
  camp: 1,
  bgBundle: "star_level_bg_109101",
});
check(
  "同 painting 取文件序首条",
  byPainting.shared_p?.name === "首条" &&
    byPainting.shared_p.skin_id === 300001,
);
check(
  "_hx bundle 过滤不收录",
  buildCatalog(templates, ["basis_hx", "aersasi_3"], undefined).entries
    .length === 1,
);
check(
  "数字后缀派生借基础名+（改造）",
  byPainting.basis_2?.name === "基础名（改造）" &&
    byPainting.basis_2.derived === true,
);
check("派生条目继承基础阵营", byPainting.basis_2?.camp === 4);
check(
  "全不命中回退 painting 本名",
  byPainting.z46_2?.name === "z46_2" && byPainting.z46_2.derived === true,
);
check("回退条目无 camp 不落字段", !("camp" in byPainting.z46_2));
check("阵营表按 ship_group 命中", byPainting.ph_upper_2?.camp === 8);
// 角色字段（舰名）：随 ship_group 命中，查不到不落字段（条目对照上面 aersasi_3 的全字段 eq，无 character）
const characters = new Map([
  [80503, "阿萨斯"],
  [40000, "基础舰"],
  [70000, "大写舰"],
]);
const charCatalog = buildCatalog(
  templates,
  bundles,
  undefined,
  nameCodes,
  camps,
  new Set(),
  new Set(),
  new Map(),
  characters,
);
const charByPainting = Object.fromEntries(
  charCatalog.entries.map((e) => [e.painting, e]),
);
check("模板条目落角色（舰名）", charByPainting.aersasi_3?.character === "阿萨斯");
check("派生条目继承基础条目角色", charByPainting.basis_2?.character === "基础舰");
check("角色查不到不落字段", !("character" in charByPainting.z46_2));
check("大写 painting 条目角色命中", charByPainting.ph_upper_2?.character === "大写舰");
// 舰种字段（type 码）：随 ship_group 命中，查不到不落字段（显示名映射在前端 typeLabel 常量表）
const types = new Map([
  [80503, 4],
  [40000, 5],
  [70000, 2],
]);
const typeCatalog = buildCatalog(
  templates,
  bundles,
  undefined,
  nameCodes,
  camps,
  new Set(),
  new Set(),
  new Map(),
  characters,
  new Set(),
  types,
);
const typeByPainting = Object.fromEntries(
  typeCatalog.entries.map((e) => [e.painting, e]),
);
check("模板条目落舰种 type 码", typeByPainting.aersasi_3?.type === 4);
check("派生条目继承基础条目舰种", typeByPainting.basis_2?.type === 5);
check("舰种查不到不落字段", !("type" in typeByPainting.z46_2));
// 同名皮肤=同一皮肤的两种资源形态（动态皮肤两条独立模板两个 bundle），合并为单条目
const dupEntry = catalog.entries.find((e) => e.name === "同名");
check(
  "撞名合并为单条目",
  catalog.entries.filter((e) => e.name === "同名").length === 1 &&
    dupEntry?.painting === "dup_1",
);
check(
  "合并条目留存并入 painting",
  dupEntry?.altPaintings?.length === 1 && dupEntry.altPaintings[0] === "dup_2",
);
check("namecode 占位符代换", byPainting.ph_ship?.name === "绫波");
check(
  "大小写不敏感命中模板（bundle 全小写）",
  byPainting.ph_upper_2?.name === "大写皮肤" &&
    byPainting.ph_upper_2.skin_id === 700001 &&
    !byPainting.ph_upper_2.derived,
);
check(
  "缺代换表保留占位符",
  buildCatalog(templates, ["ph_ship"], undefined).entries[0].name ===
    "{namecode:6}",
);
check(
  "无版本号时省略 version 字段",
  !("version" in buildCatalog(templates, bundles, undefined)),
);
check(
  "特殊条目（skin_id>=900000，未实装占位/NPC）整层剔除",
  buildCatalog(templates, ["aersasi_3", "special_p"], undefined).entries.every(
    (e) => e.painting !== "special_p",
  ),
);
// spinepainting 名单与 live2d 索引可能重合（两栖皮肤）：单条目兼落 ani，l2d 形态来自 live2d 收录
const spineCatalog = buildCatalog(
  templates,
  ["aersasi_3", "dup_1"],
  undefined,
  new Map(),
  new Map(),
  new Set(["ph_ship", "dup_1"]),
);
const spineByName = Object.fromEntries(
  spineCatalog.entries.map((e) => [e.painting, e]),
);
check(
  "spine 名单条目落 ani 标记",
  spineByName.ph_ship?.ani === true && spineByName.aersasi_3?.ani === undefined,
);
check(
  "两栖重合合并为单条目且兼落 ani",
  spineCatalog.entries.filter((e) => e.painting === "dup_1").length === 1 &&
    spineByName.dup_1?.ani === true,
);
check(
  "仅 spine 条目落 l2d: false",
  spineByName.ph_ship?.l2d === false &&
    spineByName.dup_1?.l2d === undefined &&
    spineByName.aersasi_3?.l2d === undefined,
);
const spineSet = parseSpinePaintings(
  "spinepainting/ph_ship,40374,ab\nspinepainting/ph_ship_res,5473212,ab\nspinepainting/ph_ship_asmr,9916,ab\nspinepainting/ph_ship_hx,44701,ab\nlive2d/aersasi_3,2385312,ab\n",
);
check(
  "spinepainting 剔除 _res/_asmr、忽略跨目录（_hx 由 buildCatalog 层剔除）",
  spineSet.size === 2 && spineSet.has("ph_ship") && spineSet.has("ph_ship_hx"),
);

// 静态立绘名单（hashes-painting.csv 的 <名>_tex；裸名 prefab 与 _n/_rw 辅助资源不收录）
const imageSet = parseImagePaintings(
  "painting/img_p_tex,2322142,ab\npainting/img_p,7666,ab\npainting/img_n,7304,ab\npainting/img_p_rw_tex,1745841,ab\npainting/2b_2_tex,2322142,ab\n",
);
check(
  "painting 名单只取 _tex 贴图 bundle、剥后缀（_rw 等非皮肤名由 buildCatalog 模板命中过滤）",
  imageSet.size === 3 &&
    imageSet.has("img_p") &&
    imageSet.has("img_p_rw") &&
    imageSet.has("2b_2") &&
    !imageSet.has("img_n"),
);
const imgCatalog = buildCatalog(
  templates,
  ["aersasi_3", "img_dyn"],
  undefined,
  new Map(),
  new Map(),
  new Set(["img_dyn"]),
  new Set(["basis", "img_dyn", "img_no_tpl"]),
);
const imgByName = Object.fromEntries(
  imgCatalog.entries.map((e) => [e.painting, e]),
);
check(
  "painting 名单条目落 img 标记且 l2d:false",
  imgByName.basis?.img === true && imgByName.basis?.l2d === false,
);
check(
  "img 条目 parts 缺省回退 <名>_tex",
  JSON.stringify(imgByName.basis?.parts) === JSON.stringify(["basis_tex"]),
);
const partsCatalog = buildCatalog(
  templates,
  ["aersasi_3"],
  undefined,
  new Map(),
  new Map(),
  new Set(),
  new Set(["basis"]),
  new Map([["basis", ["basis_tex", "basis_rw_tex"]]]),
);
check(
  "img 条目 parts 取依赖闭包清单",
  JSON.stringify(
    partsCatalog.entries.find((e) => e.painting === "basis")?.parts,
  ) === JSON.stringify(["basis_tex", "basis_rw_tex"]),
);
check(
  "动态皮肤的静态退化图不单独立目",
  imgCatalog.entries.filter((e) => e.painting === "img_dyn").length === 1 &&
    imgByName.img_dyn?.ani === true &&
    imgByName.img_dyn?.img === undefined,
);
check("模板不在册的 painting 不收录", imgByName.img_no_tpl === undefined);
check("非皮肤 painting（无模板命中）不收录", !("2b_2" in imgByName));
// 同名条目：静态立绘不并入动态条目（形态开关/拉取路径按 ani 语义装配）
const crossCatalog2 = buildCatalog(
  templates,
  ["dup_1"],
  undefined,
  new Map(),
  new Map(),
  new Set(),
  new Set(["dup_2"]),
);
check(
  "同名静态立绘与动态条目不合并",
  crossCatalog2.entries.filter((e) => e.name === "同名").length === 2 &&
    crossCatalog2.entries.find((e) => e.painting === "dup_2")?.img === true,
);

const firstChars = catalog.entries.map((e) => e.name[0]);
check(
  "首字符类别单调不减（符号→数字→字母→汉字）",
  firstChars.every(
    (ch, i) => i === 0 || classOf(ch) >= classOf(firstChars[i - 1]),
  ),
);

// App 内目录重排的名单段解析（src/mobile/catalog.js）：全类别 hashes.csv 只取 live2d/ 前缀
section("parseLive2dNames");
eq(
  "只收 live2d/ 前缀行",
  parseLive2dNames(
    "live2d/aersasi_3,2385312,ab\nspinepainting/ph_ship,40374,ab\npainting/xxx,1,ab\nlive2d/basis_1,10,ab\n\n",
  ).join(","),
  "aersasi_3,basis_1",
);
eq("无 live2d 段返回空名单", parseLive2dNames("spinepainting/x,1,ab").length, 0);

// dock 判据：statistics 在册 group 才收录（NPC 立绘/CG 用图/老版本遗留模板整层剔除）。
// 合成模板：NPC twin 先于真身（复现文件序陷阱），同 painting 撞名时在册条目优先。
const dockText = [
  "_G.pg.base.ship_skin_template[900001] = {",
  '\tname = "NPC苝",',
  '\tpainting = "twin_p",',
  "\tship_group = 90001,",
  "\tid = 900001",
  "}",
  "_G.pg.base.ship_skin_template[399001] = {",
  '\tname = "真身舰",',
  '\tpainting = "twin_p",',
  "\tship_group = 39900,",
  "\tid = 399001",
  "}",
  "_G.pg.base.ship_skin_template[900002] = {",
  '\tname = "CG用图",',
  '\tpainting = "cg_p",',
  "\tship_group = 90002,",
  "\tid = 900002",
  "}",
  "_G.pg.base.ship_skin_template[990001] = {",
  '\tname = "遗留模型",',
  '\tpainting = "legacy_p",',
  "\tship_group = 99000,",
  "\tid = 990001",
  "}",
  "_G.pg.base.ship_skin_template[399002] = {",
  '\tname = "真身舰",',
  '\tpainting = "suffixed",',
  "\tship_group = 39900,",
  "\tid = 399002",
  "}",
].join("\n");
const dockTemplates = readAllSkinTemplates(dockText);
const dockGroups = new Set([39900]);
const dockCatalog = buildCatalog(
  dockTemplates,
  ["twin_p", "legacy_p", "suffixed_2", "orphan_p"],
  undefined,
  new Map(),
  new Map(),
  new Set(["legacy_p"]),
  new Set(["cg_p"]),
  new Map(),
  new Map([[39900, "真身舰名"]]),
  dockGroups,
);
const dockByName = Object.fromEntries(
  dockCatalog.entries.map((e) => [e.painting, e]),
);
check(
  "同 painting NPC twin 与真身撞名时取在册条目",
  dockByName.twin_p?.skin_id === 399001 &&
    dockByName.twin_p?.name === "真身舰",
);
check("撞名条目落角色（舰名）", dockByName.twin_p?.character === "真身舰名");
check(
  "NPC 专属 painting 整层剔除",
  dockByName.cg_p === undefined &&
    !dockCatalog.entries.some((e) => e.ship_group === 90001),
);
check(
  "老版本遗留 spine 模型（statistics 不在册）剔除",
  dockByName.legacy_p === undefined,
);
check(
  "数字后缀派生条目在册 group 收录",
  dockByName.suffixed_2?.name === "真身舰（改造）" &&
    dockByName.suffixed_2?.character === "真身舰名",
);
check("查无模板的散件 bundle 剔除", dockByName.orphan_p === undefined);
// statistics bundle 缺席（空集）时判据旁路：撞名回退文件序首条、NPC 条目保持收录
const noDockCatalog = buildCatalog(
  dockTemplates,
  ["twin_p", "cg_p"],
  undefined,
  new Map(),
  new Map(),
  new Set(),
  new Set(),
  new Map(),
  new Map(),
  new Set(),
);
const noDockByName = Object.fromEntries(
  noDockCatalog.entries.map((e) => [e.painting, e]),
);
check(
  "判据旁路时撞名回退文件序首条",
  noDockByName.twin_p?.name === "NPC苝",
);
check("判据旁路时 NPC 条目保持收录", noDockByName.cg_p?.name === "CG用图");

section("classifyState");
const baked = new Set(["baked_p"]);
eq("已烘焙", classifyState(baked, "baked_p", true), "baked");
eq("未烘焙但有 bundle 缓存", classifyState(baked, "cached_p", true), "cached");
eq("远端未拉取", classifyState(baked, "remote_p", false), "remote");

// 形态拉取的条目解析：白名单含 altPaintings（spine 侧 bundle 名），ani 判定按命中路径
section("resolveCatalogEntry / isAniPainting");
const formCatalog = {
  entries: [
    { painting: "skin_l", name: "双形态", ani: true, altPaintings: ["skin_s"] },
    { painting: "skin_ani", name: "纯 ani", ani: true, l2d: false },
    { painting: "skin_only", name: "纯 l2d" },
    {
      painting: "skin_img",
      name: "纯立绘",
      img: true,
      l2d: false,
      parts: ["skin_img_tex"],
      bgBundle: "skin_img_bg",
    },
    {
      painting: "skin_dyn",
      name: "ani带静态",
      ani: true,
      l2d: false,
      static: true,
      staticParts: ["skin_dyn_tex"],
    },
  ],
};
eq("基底名命中", resolveCatalogEntry(formCatalog, "skin_l")?.name, "双形态");
eq(
  "altPaintings 名命中同条目",
  resolveCatalogEntry(formCatalog, "skin_s")?.painting,
  "skin_l",
);
eq("不在目录返回 null", resolveCatalogEntry(formCatalog, "ghost"), null);
check("基底 l2d 皮肤非 ani", isAniPainting(formCatalog, "skin_only") === false);
check(
  "双形态基底仍走 live2d 拉取",
  isAniPainting(formCatalog, "skin_l") === false,
);
check(
  "altPaintings 名恒走 spinepainting 拉取",
  isAniPainting(formCatalog, "skin_s") === true,
);
check(
  "纯 ani 基底走 spinepainting 拉取",
  isAniPainting(formCatalog, "skin_ani") === true,
);
check(
  "不在目录非 ani（白名单先行拒绝）",
  isAniPainting(formCatalog, "ghost") === false,
);

// 静态立绘拉取路径判定：img 条目走 painting/<名>_tex
check(
  "img 条目走 painting 拉取",
  isImgPainting(formCatalog, "skin_img") === true,
);
check("l2d 条目非 img", isImgPainting(formCatalog, "skin_only") === false);
check("不在目录非 img", isImgPainting(formCatalog, "ghost") === false);

section("bundlesReady");
// 临时目录注入 + 远端大小 stub：l2d/img 只查主 bundle，ani 需主 bundle + _res 依赖对，
// 且本地字节数必须与索引远端大小一致（设备侧重导过时本地旧包不得以"在盘"名义混过）
// kind 约定与 api.js 一致："l2d"/"ani"=主包、"aniRes"=spine 的 _res、"img"=静态立绘贴图包
const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const bundlesDir = mkdtempSync(join(tmpdir(), "bundles-ready-"));
const SIZES = {
  skin_only: 100,
  skin_s: 200,
  skin_s_res: 2000,
  skin_ani_res: 3000,
  skin_img_painting: 500,
  skin_img_tex: 500,
  skin_img_bg: 400,
  skin_dyn: 600,
  skin_dyn_painting: 500,
  skin_dyn_tex: 500,
};
for (const [f, size] of Object.entries(SIZES))
  writeFileSync(join(bundlesDir, f), Buffer.alloc(size));
const sizeOf = (painting, kind) =>
  kind === "aniRes"
    ? (SIZES[`${painting}_res`] ?? null)
    : (SIZES[painting] ?? null);
eq(
  "l2d 主 bundle 在盘且大小一致即就绪",
  bundlesReady(formCatalog, ["skin_only"], bundlesDir, sizeOf),
  true,
);
check(
  "ani 新结构 + 静态侧闭包齐全即就绪",
  bundlesReady(formCatalog, ["skin_dyn"], bundlesDir, sizeOf) === true,
);
rmSync(join(bundlesDir, "skin_dyn_painting"));
check(
  "ani 新结构缺静态侧闭包不就绪",
  bundlesReady(formCatalog, ["skin_dyn"], bundlesDir, sizeOf) === false,
);
writeFileSync(join(bundlesDir, "skin_dyn_painting"), Buffer.alloc(500));
check(
  "img 散件闭包（prefab+parts+背景包）全部在盘且大小一致即就绪",
  bundlesReady(formCatalog, ["skin_img"], bundlesDir, sizeOf) === true,
);
writeFileSync(join(bundlesDir, "skin_img_bg"), Buffer.alloc(399));
check(
  "img 背景包大小与索引不符不就绪",
  bundlesReady(formCatalog, ["skin_img"], bundlesDir, sizeOf) === false,
);
writeFileSync(join(bundlesDir, "skin_img_bg"), Buffer.alloc(400));
writeFileSync(join(bundlesDir, "skin_img_tex"), Buffer.alloc(499));
check(
  "img 散件包大小与索引不符不就绪",
  bundlesReady(formCatalog, ["skin_img"], bundlesDir, sizeOf) === false,
);
writeFileSync(join(bundlesDir, "skin_img_tex"), Buffer.alloc(500));
// 索引查不到散件包大小（保守不就绪）
check(
  "img 散件包索引缺失不就绪",
  bundlesReady(formCatalog, ["skin_img"], bundlesDir, (p, k) =>
    k === "img" && p === "skin_img_tex" ? null : sizeOf(p, k),
  ) === false,
);
check(
  "缺 bundle 不就绪",
  bundlesReady(formCatalog, ["ghost"], bundlesDir, sizeOf) === false,
);
check(
  "ani 索引有 _res 条目但本地缺 → 不就绪",
  bundlesReady(formCatalog, ["skin_ani"], bundlesDir, sizeOf) === false,
);
check(
  "ani 主包 + _res 齐全且大小一致即就绪",
  bundlesReady(formCatalog, ["skin_s"], bundlesDir, sizeOf),
  true,
);
check(
  "清单任一缺件整体不就绪",
  bundlesReady(formCatalog, ["skin_only", "ghost"], bundlesDir, sizeOf) ===
    false,
);
check(
  "远端大小查不到（索引缺失）保守不就绪",
  bundlesReady(formCatalog, ["skin_only"], bundlesDir, () => null) === false,
);
// 9.8 新结构：索引无 _res 条目（骨架并入主包）且本地无 _res → 就绪
rmSync(join(bundlesDir, "skin_s_res"));
const sizeOfNew = (painting, kind) =>
  kind === "aniRes" ? null : (SIZES[painting] ?? null);
check(
  "ani 新结构（索引无 _res、本地无 _res）就绪",
  bundlesReady(formCatalog, ["skin_s"], bundlesDir, sizeOfNew) === true,
);
// 本地残留旧 _res 而索引无条目 = 过期残留，不就绪（交给拉取链清理）
writeFileSync(join(bundlesDir, "skin_s_res"), Buffer.alloc(1999));
check(
  "ani 新结构但本地残留旧 _res 不就绪",
  bundlesReady(formCatalog, ["skin_s"], bundlesDir, sizeOfNew) === false,
);
rmSync(join(bundlesDir, "skin_s_res"));
// 混版本陷阱（aluomangshi_2 实测）：主包已重拉、_res 还是旧包且大小对不上索引
writeFileSync(join(bundlesDir, "skin_s_res"), Buffer.alloc(1999));
check(
  "ani 本地 _res 大小与索引不符（旧包）不就绪",
  bundlesReady(formCatalog, ["skin_s"], bundlesDir, sizeOf) === false,
);
rmSync(bundlesDir, { recursive: true, force: true });

// 双形态条目一次拉全：基底 + altPaintings 去重入列，已烘焙的侧跳过
section("pullPaintings");
const none = new Set();
eq(
  "双形态条目基底+alt 一次拉全",
  pullPaintings(formCatalog.entries[0], none).join(","),
  "skin_l,skin_s",
);
eq(
  "纯 l2d 条目只拉基底",
  pullPaintings(formCatalog.entries[2], none).join(","),
  "skin_only",
);
eq(
  "纯 ani 条目只拉基底",
  pullPaintings(formCatalog.entries[1], none).join(","),
  "skin_ani",
);
eq(
  "纯立绘条目只拉基底",
  pullPaintings(formCatalog.entries[3], none).join(","),
  "skin_img",
);
eq(
  "已烘焙的侧跳过（形态开关补拉 alt 时基底不重拉）",
  pullPaintings(formCatalog.entries[0], new Set(["skin_l"])).join(","),
  "skin_s",
);
eq(
  "两侧都烘焙则列表为空（409 已烘焙）",
  pullPaintings(formCatalog.entries[0], new Set(["skin_l", "skin_s"])).length,
  0,
);

section("shop_id / default_skin 烘焙 + 最新排序");
// 设备侧 shop_id 可能是字符串（Lua 数值域直解），统一 Number 归一；skin_type -1 = 初始立绘
{
  const shopTemplates = templatesFromSharecfg(
    new Map([
      [1, { name: "初始", painting: "p_base", ship_group: 100, skin_type: -1 }],
      [2, { name: "商城皮", painting: "p_shop", ship_group: 200, skin_type: 4, shop_id: "71445" }],
      [3, { name: "婚纱", painting: "p_oath", ship_group: 300, skin_type: 1 }],
      // 双形态同名对：l2d 侧无 shop_id，ani 侧有 —— 合并取 max
      [4, { name: "双形态", painting: "p_dual_l", ship_group: 400, skin_type: 4 }],
      [5, { name: "双形态", painting: "p_dual_s", ship_group: 400, skin_type: 4, shop_id: 71000 }],
    ]),
  );
  const shopCatalog = buildCatalog(
    shopTemplates,
    ["p_base", "p_shop", "p_dual_l"],
    undefined,
    new Map(),
    new Map(),
    new Set(["p_dual_s"]),
    new Set(["p_oath"]),
  );
  const byP = Object.fromEntries(shopCatalog.entries.map((e) => [e.painting, e]));
  eq("字符串 shop_id 归一为数值", byP.p_shop.shop_id, 71445);
  eq("无 shop_id 不落字段", byP.p_oath.shop_id, undefined);
  eq("初始立绘标 default_skin", byP.p_base.default_skin, true);
  eq("非初始不标 default_skin", byP.p_oath.default_skin, undefined);
  eq("双形态合并继承 max shop_id", byP.p_dual_l.shop_id, 71000);
  check("双形态合并保 ani 标记", byP.p_dual_l.ani === true);

  const tabs = shopCatalog.entries.map((e) => ({
    id: e.painting,
    label: e.name,
    shopId: e.shop_id ?? 0,
    defaultSkin: !!e.default_skin,
  }));
  const sorted = [...tabs].sort(compareByNewest);
  eq(
    "最新排序：商城 > 婚纱/活动 > 初始",
    sorted.map((t) => t.id).join(","),
    "p_shop,p_dual_l,p_oath,p_base",
  );
  // 目录未重生成（全部缺 shopId）时退化为：非初始在前（保目录预处理序）、初始殿后
  const legacy = tabs.map((t) => ({ ...t, shopId: 0 }));
  const legacySorted = [...legacy].sort(compareByNewest);
  check(
    "缺 shopId 退化排序仍把初始立绘殿后",
    legacySorted[legacySorted.length - 1].id === "p_base",
  );
  eq(
    "退化序非初始段保持目录预处理序",
    legacySorted
      .slice(0, -1)
      .map((t) => t.id)
      .sort()
      .join(","),
    "p_dual_l,p_oath,p_shop",
  );
}

finish();
