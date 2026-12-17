// 设备直解表 -> 规范 Lua 表文本 渲染器（平台无关）。
// 设备侧表（sharecfgdata/luabuilds）解码出 { 键 -> 表对象 } 后，按消费方的
// 条目锚点格式渲染回规范文本，供 bake 层的既有文本解析器直读——设备路径与
// 规范文本由 lua.js 解析器统一消费，渲染保真度由解析器兜底校验。
//
// 渲染形态（规范文本锚定格式）：
//   键控表   \t<前缀>[<键>] = {\n\t\t字段 = 值,\n\t};
//   命名表   \t<前缀>.<键> = {\n...\n\t};
//   值 = 数值/true/false/"字符串"（转义引号反斜杠换行）/嵌套 {...}/数组 {a,b,...}
// null 字段跳过（规范文本无 nil 字段形态，编译产物中亦罕见）。

// 值渲染（内部层，带缩进）
function renderValue(v, indent) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") {
    // 数值直出（整数精确，浮点用 JS 最短表示）
    return Number.isInteger(v) ? String(v) : String(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return "{}";
    const inner = v
      .map((item) => indent + "\t" + renderValue(item, indent + "\t"))
      .filter((s) => s !== null);
    return "{\n" + inner.join(",\n") + ",\n" + indent + "}";
  }
  if (typeof v === "object") {
    const keys = Object.keys(v);
    if (keys.length === 0) return "{}";
    const inner = keys
      .map((k) => {
        const rendered = renderValue(v[k], indent + "\t");
        if (rendered === null) return null;
        return (
          indent +
          "\t" +
          (/^[A-Za-z_]\w*$/.test(k) ? k : "[" + JSON.stringify(k) + "]") +
          " = " +
          rendered +
          ","
        );
      })
      .filter((s) => s !== null);
    if (inner.length === 0) return "{}";
    return "{\n" + inner.join("\n") + "\n" + indent + "}";
  }
  return null;
}

// 单条目渲染：header 为条目锚点行（不含 = {），fields 为条目对象；
// 顶层字段单 tab（规范文本形态，readTemplateByPainting 等行锚点依赖），
// 嵌套字段逐层加深；_G. 前缀形态（sharecfgdata 设备表）锚点顶行开始，无前导 tab
function renderEntry(header, fields, gPrefix) {
  const body = Object.keys(fields)
    .map((k) => {
      const rendered = renderValue(fields[k], "\t");
      if (rendered === null) return null;
      return (
        "\t" +
        (/^[A-Za-z_]\w*$/.test(k) ? k : "[" + JSON.stringify(k) + "]") +
        " = " +
        rendered +
        ","
      );
    })
    .filter((s) => s !== null);
  return (gPrefix ? "" : "\t") + header + " = {\n" + body.join("\n") + "\n\t};";
}

/**
 * 表渲染：Map/对象（键 -> 条目对象）→ 规范 Lua 表文本。
 * @param prefix  条目锚点前缀，如 "pg.base.ship_l2d"、"pg.base.character_voice"
 * @param entries { 键 -> 条目对象 }（Map 或普通对象）
 * @param keyStyle "bracket"（\tprefix[<键>] = {...}）| "dot"（\tprefix.<键> = {...}）
 * @param gPrefix  条目锚点带 _G. 前缀（sharecfgdata 设备表形态），默认 false
 */
export function renderSharecfgTable(
  prefix,
  entries,
  keyStyle = "bracket",
  gPrefix = false,
) {
  const list =
    entries instanceof Map ? [...entries.entries()] : Object.entries(entries);
  const g = gPrefix ? "_G." : "";
  const parts = [];
  for (const [key, fields] of list) {
    if (!fields || typeof fields !== "object") continue;
    const keyText = keyStyle === "bracket" ? "[" + key + "]" : "." + key;
    parts.push(renderEntry(g + prefix + keyText, fields, gPrefix));
  }
  return parts.join("\n") + "\n";
}
