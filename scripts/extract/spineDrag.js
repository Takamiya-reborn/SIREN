// spine（ani）皮肤拖拽交互配置解析：spinepaintingconst.lua 的 ship_drag_datas 表 -> 归一化 JSON。
// 数据源是混淆 Lua（view/ship/spinepaintingconst.lua，控制层常量表），结构为 painting 名键控的
// 拖拽配置（SpinePainting 状态机的配置源，语义见 .agent/spine-interaction.md）。
//
// 混淆形态要点：drag_data.type 引用 slot0.drag_type_normal/drag_type_list 常量（1/3），
// 解析期解出 "normal"/"list"。action/change_idle/idle/event 四个字段在游戏侧按源类型分流
// （字符串 = 单值，表 = 数组随机或按当前待机名取同位），烘焙保留 string|Array 原型不归一。
//
// bakeSpineDragData(text, painting) -> { type, lockLayer, config, actionEnable? } | null。
// painting 无配置（含 text 为 null/快照缺失）返回 null，调用方走全旁路降级。

// slot0.<名> 引用的解析表：const 文件头部 slot0.drag_type_normal = 1 / drag_type_list = 3，
// 烘焙直接落语义名（游戏 SpinePaintingConst.drag_type_normal/list 的消费值）。
const SLOT0_CONSTS = { drag_type_normal: "normal", drag_type_list: "list" };

/** 从 src 的 at 位置起解析一个 Lua 值（表/字符串/数字/布尔/slot0 引用），返回 [value, nextIndex]。
 * 只覆盖配置数据的语法面：花括号表、裸标识符键与 ["名"] 键、双引号字符串（含 \" 转义）、
 * 十进制数、true/false、slot0.<名>。注释与长括号字符串不在数据文件中出现，不处理。 */
function parseLuaValue(src, at) {
  let i = at;
  const ws = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  ws();
  const c = src[i];
  if (c === '"') {
    let out = "";
    i++;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === "\\") {
        i++;
        const e = src[i];
        out += e === "n" ? "\n" : e === "t" ? "\t" : e;
      } else out += src[i];
      i++;
    }
    return [out, i + 1];
  }
  if (c === "{") {
    i++;
    const table = {};
    const items = []; // 隐式数组项（无键）：全隐式的表落真 Array（config_client 等）
    let explicitKeys = 0;
    for (;;) {
      ws();
      if (i >= src.length) throw new Error("Lua 表未闭合");
      if (src[i] === "}")
        return [explicitKeys === 0 && items.length ? items : table, i + 1];
      // 键：[expr] 形式或裸标识符（painting 名有数字开头如 404_2）；裸词后不跟 = 时
      // 不是键，回退到值解析（true/false/数字/slot0 引用统一走 parseLuaValue）
      let key = null;
      if (src[i] === "[") {
        const [k, next] = parseLuaValue(src, i + 1);
        key = k;
        i = next;
        ws();
        if (src[i] !== "=") throw new Error(`Lua 表键后缺 =（偏移 ${i}）`);
        i++;
      } else if (/[A-Za-z0-9_]/.test(src[i])) {
        let j = i;
        while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
        const wordEnd = j;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === "=") {
          key = src.slice(i, wordEnd);
          i = j + 1;
        }
      }
      const [value, next] = parseLuaValue(src, i);
      i = next;
      if (key === null) items.push(value);
      else {
        explicitKeys++;
        table[key] = value;
      }
      ws();
      if (src[i] === ",") i++;
    }
  }
  if (c === "-" && src[i + 1] === "-") {
    while (i < src.length && src[i] !== "\n") i++;
    return parseLuaValue(src, i);
  }
  // 布尔/数字/slot0.<名>
  const rest = src.slice(i);
  const bool = rest.match(/^(true|false)\b/);
  if (bool) return [bool[1] === "true", i + bool[0].length];
  const num = rest.match(/^-?\d+(?:\.\d+)?/);
  if (num) return [Number(num[0]), i + num[0].length];
  const ref = rest.match(/^slot0\.([A-Za-z0-9_]+)/);
  if (ref) {
    if (!(ref[1] in SLOT0_CONSTS))
      throw new Error(`未知 slot0 常量引用 ${ref[1]}（偏移 ${i}）`);
    return [SLOT0_CONSTS[ref[1]], i + ref[0].length];
  }
  throw new Error(`Lua 值解析失败（偏移 ${i}）：${rest.slice(0, 24)}`);
}

/** 解析 ship_drag_datas 全表：painting 名 -> 原始条目。快照缺段返回空对象。 */
export function parseShipDragDatas(constText) {
  const head = constText.indexOf("slot0.ship_drag_datas = {");
  if (head < 0) return {};
  const [table] = parseLuaValue(
    constText,
    head + "slot0.ship_drag_datas = ".length,
  );
  return table;
}

// 单值字段透传、数组字段收集的映射（键：Lua 源字段 -> 归一化字段）
const PASS_FIELDS = [
  ["hit", "hit"],
  ["skin", "skin"],
  ["click", "click"],
  ["idle", "idle"],
  ["action", "action"],
  ["change_idle", "changeIdle"],
  ["event", "event"],
  ["skin_change", "skinChange"],
  ["action_cv", "actionCv"],
  ["finish_cv", "finishCv"],
  ["fold", "fold"],
  ["fold_chat", "foldChat"],
  ["is_default", "isDefault"],
  ["favor", "favor"],
  ["lit", "lit"],
  ["lit_start", "litStart"],
];

function normalizeEntry(e) {
  const out = { active: e.active !== false };
  for (const [from, to] of PASS_FIELDS) {
    if (e[from] !== undefined && e[from] !== "") out[to] = e[from];
  }
  if (Array.isArray(e.effect_hide)) out.effectHide = e.effect_hide;
  if (Array.isArray(e.clear_track)) out.clearTrack = e.clear_track;
  if (Array.isArray(e.alpha_data)) out.alphaData = e.alpha_data;
  return out;
}

/** 烘焙单个 painting 的拖拽配置。语义映射见 .agent/spine-interaction.md 的 ship_drag_datas 节。 */
export function bakeSpineDragData(constText, painting) {
  if (!constText || !painting) return null;
  const raw = parseShipDragDatas(constText)[painting];
  if (!raw?.drag_data) return null;
  const d = raw.drag_data;
  // list 型的 config_client 是纯动作名数组（点击依序播），不走条目归一化
  const out = {
    type: d.type === "list" ? "list" : "normal",
    lockLayer: d.lock_layer === true,
    config: Array.isArray(d.config_client)
      ? d.type === "list"
        ? d.config_client
        : d.config_client.map(normalizeEntry)
      : [],
  };
  if (Array.isArray(raw.action_enable)) {
    out.actionEnable = raw.action_enable.map((a) => ({
      name: a.name,
      ignore: Array.isArray(a.ignore) ? a.ignore : [],
    }));
  }
  return out;
}
