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
 * 十进制数、true/false、slot0.<名>。注释与长括号字符串不在数据文件中出现，不处理。
 * 导出给同语法的配置表解析方（ship_skin_expression 等烘焙模块）共用。 */
export function parseLuaValue(src, at) {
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
  const out = {};
  // active 只在源条目显式给出时透传（全表只出现 true）：缺省 = 无 active = 触区可见性
  // 受本条目 idle/skin 门控（游戏 updateHitArea 对无 active 的 hit 条目逐条 SetActive）；
  // 显式 active = true = 触区不参与门控。缺省补 true 会把门控语义整个翻掉。
  if (e.active !== undefined) out.active = e.active;
  for (const [from, to] of PASS_FIELDS) {
    if (e[from] !== undefined && e[from] !== "") out[to] = e[from];
  }
  if (Array.isArray(e.effect_hide)) out.effectHide = e.effect_hide;
  if (Array.isArray(e.clear_track)) out.clearTrack = e.clear_track;
  if (Array.isArray(e.alpha_data)) out.alphaData = e.alpha_data;
  return out;
}

/** 烘焙单个 painting 的拖拽配置。语义映射见 .agent/spine-interaction.md 的 ship_drag_datas 节。
 * 查表大小写不敏感：游戏权威 painting 串来自 ship_skin_template.painting（带原大小写，
 * 如 I404_2/*_DOA），本地目录名来自 bundle 名（Unity 全小写）；表键无大小写冲突，放宽安全。 */
export function bakeSpineDragData(constText, painting) {
  if (!constText || !painting) return null;
  const table = parseShipDragDatas(constText);
  const raw =
    table[painting] ??
    table[
      Object.keys(table).find((k) => k.toLowerCase() === painting.toLowerCase())
    ];
  if (!raw?.drag_data) return null;
  const d = raw.drag_data;
  // hit_area 名单 = 拖拽分发的白名单（游戏 getDragTouchAble：只有名单内触区挂监听；
  // 缺省/空表 = 无拖拽分发，触区走特殊触点/语音路径）。名单含预制体不存在的名字时
  // 该条目游戏内同样死（无子物体可命中），运行时按实际触区矩形分发自然对齐。
  const out = {
    hitArea: Array.isArray(raw.hit_area) ? raw.hit_area : [],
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
  // 表情层数字动作偏移（游戏 getMultipFaceAction）：{name: 分区名名单, data: [[待机名, offset]...]}。
  // SetAction（任意轨）时动作名可解析为 ≥0 数字且当前待机名命中 data 行 → 数字 + offset；
  // multipleFaceFlag 按当前分区名（单骨架 = 变体名）是否在 name 名单开启。空表不落字段。
  if (
    raw.multiple_face &&
    Array.isArray(raw.multiple_face.name) &&
    Array.isArray(raw.multiple_face.data) &&
    raw.multiple_face.data.length
  ) {
    out.multipleFace = {
      names: raw.multiple_face.name,
      data: raw.multiple_face.data,
    };
  }
  return out;
}
