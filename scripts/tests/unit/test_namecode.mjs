// {namecode:N} 占位符代换单测：代换表解析、名字代换、烘焙元数据落盘接线（l2d.json name）。
// 全部合成配置，不依赖真实资产与设备。
import { suite } from "../helpers/suite.mjs";
import { readNameCodes, resolveNamecode } from "../../lua/nameCode.js";
import { bakeL2dFromSources } from "../../extract/l2d/l2dBake.js";

const { check, eq, section, finish } = suite("namecode 代换");

section("readNameCodes：解析与转义还原");
const DEVICE_TEXT = [
  '_G.pg.base.name_code[463] = { name = "乌尔里希·冯·胡滕", ... }',
  '_G.pg.base.name_code[6] = { name = "绫波", ... }',
  '_G.pg.base.name_code[7] = { name = "带\\"转义\\"的名字", ... }',
].join("\n");
const codes = readNameCodes(DEVICE_TEXT);
eq("条目数", codes.size, 3);
eq("普通条目", codes.get("463"), "乌尔里希·冯·胡滕");
eq("转义引号还原", codes.get("7"), '带"转义"的名字');
eq("缺设备文本回空表", readNameCodes(null).size, 0);

section("resolveNamecode：占位符代换");
eq("整名占位", resolveNamecode("{namecode:463}", codes), "乌尔里希·冯·胡滕");
eq("嵌在前后缀之间", resolveNamecode("{namecode:6}改", codes), "绫波改");
eq("表外 id 保留原样", resolveNamecode("{namecode:9999}", codes), "{namecode:9999}");
eq("普通名字原样", resolveNamecode("无占位符", codes), "无占位符");

section("烘焙接线：l2d.json 的 name 字段落盘前代换");
// 与游戏快照同构的最小模板片段（条目头行匹配解析器，字段用 \t 缩进）
const TEMPLATE_TEXT = [
  "_G.pg.base.ship_skin_template[405030] = {",
  '\tname = "{namecode:463}",',
  '\tpainting = "wuerlixi",',
  "\tship_group = 40503,",
  "}",
].join("\n");
const meta = bakeL2dFromSources(
  { shipSkinTemplate: TEMPLATE_TEXT, nameCode: DEVICE_TEXT },
  "wuerlixi",
  {},
  { warn() {} },
);
eq("l2d.json name 代换", meta.name, "乌尔里希·冯·胡滕");
const metaNoTable = bakeL2dFromSources(
  { shipSkinTemplate: TEMPLATE_TEXT },
  "wuerlixi",
  {},
  { warn() {} },
);
eq("缺代换表保留占位符", metaNoTable.name, "{namecode:463}");

finish();
