// {namecode:N} 占位符代换：共用模板皮肤（弗莱彻级/雷级等）的名字字段在数据表里是
// {namecode:N} 占位符，游戏运行时按 name_code 表代换舰名；落盘前在此代换。
// 代换表来自 name_code.lua 设备直解文本（lua/sources.js 渲染的 pg.base.name_code），
// 缺脚本包时返回空表，占位符保留原样。

// name_code.lua 条目行格式 pg.base.name_code[<id>] = { name = "舰名", ... }
const NAME_CODE_RE =
  /pg\.base\.name_code\[(\d+)\] = \{\s*name = "((?:[^"\\]|\\.)*)"/g;

// 皮肤名中的运行时占位符
const NAMECODE_PH_RE = /\{namecode:(\d+)\}/g;

/** 解析代换表（id -> 舰名）；设备直解文本缺失时返回空表。 */
export function readNameCodes(deviceText = null) {
  if (!deviceText) return new Map();
  const codes = new Map();
  for (const [, id, name] of deviceText.matchAll(NAME_CODE_RE)) {
    codes.set(id, name.replace(/\\(["\\])/g, "$1"));
  }
  return codes;
}

/** 代换名字里的全部 {namecode:N} 占位符；表中无此 id 时保留占位符原样。 */
export function resolveNamecode(name, nameCodes) {
  return name.replace(NAMECODE_PH_RE, (ph, id) => nameCodes.get(id) ?? ph);
}
