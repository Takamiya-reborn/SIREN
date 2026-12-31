/** 侧栏皮肤清单筛选与排序状态（消费方 SkinTab.vue）：搜索关键字 + 状态/形态/阵营三层档位叠加 + 最新/名称排序。 */
import { computed, ref, watch } from "vue";
import { CAMP_ORDER } from "../../catalog.js";

export const SORT_STORAGE_KEY = "l2d.skinSort";

function readSavedSort() {
  try {
    const v = globalThis.localStorage?.getItem(SORT_STORAGE_KEY);
    return v === "name" || v === "newest" ? v : "newest";
  } catch {
    return "newest";
  }
}

/** 按商城上架序从新到旧比较（不是发布时间序——游戏侧不维护皮肤上架/发布时间，
 * shop_id 是商城首次上架计数器，活动/婚纱皮无上架记录、复刻不影响首上架号，这是
 * 数据边界内的妥协而非伪精确）：有 shopId 的商城皮肤倒序在前，无 shopId 的婚纱/
 * 活动皮次之，初始立绘殿后；同级保持调用方的稳定序（名称序） */
export function compareByNewest(a, b) {
  const sa = a.shopId || 0;
  const sb = b.shopId || 0;
  if (sa !== sb) return sb - sa;
  const da = a.defaultSkin ? 1 : 0;
  const db = b.defaultSkin ? 1 : 0;
  return da - db;
}

/**
 * @param tabs SkinTab 条目数组（[{ id, label, state, camp, character, thumb, ani, l2d, shopId, defaultSkin, search }]）
 */
export function useSkinFilters(tabs) {
  /** 排序模式：newest=按上架时间从新到旧（默认），name=按目录名称序；localStorage 持久化 */
  const sortMode = ref(readSavedSort());
  watch(sortMode, (v) => {
    try {
      globalThis.localStorage?.setItem(SORT_STORAGE_KEY, v);
    } catch {}
  });
  function setSort(mode) {
    if (mode === "newest" || mode === "name") sortMode.value = mode;
  }

  /** 搜索框输入与生效关键字分离：全量目录上千条目，逐键重筛重排 + 整列重渲太重，
   * 输入去抖 150ms 后才落 query 触发重算（清空按钮与代码置空走同一入口，同样即时生效的是输入框） */
  const queryInput = ref("");
  const query = ref("");
  let queryTimer = 0;
  watch(queryInput, (v) => {
    clearTimeout(queryTimer);
    if (!v) {
      query.value = "";
      return;
    }
    queryTimer = setTimeout(() => (query.value = v), 150);
  });
  const filtered = computed(() => {
    let list = tabs.value;
    if (stateFilter.value !== "all") {
      list = list.filter((tab) => (tab.state ?? "baked") === stateFilter.value);
    }
    if (typeFilter.value !== null) {
      // 形态过滤：Live2D=有 l2d 版本可加载，Ani=有 spine 版本，立绘=纯静态图；两栖皮肤两个动态档都命中
      list = list.filter((tab) =>
        typeFilter.value === "ani"
          ? (tab.ani ?? false)
          : typeFilter.value === "img"
            ? (tab.img ?? false)
            : (tab.l2d ?? true),
      );
    }
    if (campFilter.value) {
      list = list.filter((tab) => tab.camp === campFilter.value);
    }
    const q = query.value.trim().toLowerCase();
    if (q) {
      // 搜索键由清单构造方预计算（label/character/id 合一的小写串，\n 分隔不跨字段命中）；
      // 缺 search 的旧来源就地现拼，语义同逐字段 includes
      list = list.filter((tab) =>
        (
          tab.search ??
          `${tab.label ?? ""}\n${tab.character ?? ""}\n${tab.id ?? ""}`.toLowerCase()
        ).includes(q),
      );
    }
    // 最新排序在筛选之后叠加：Array.sort 稳定，同级保持名称预处理序
    if (sortMode.value === "newest") {
      list = [...list].sort(compareByNewest);
    }
    return list;
  });

  /** 状态筛选：chips 兼作圆点图例，计数为 0 的档位隐藏（全部恒显） */
  const STATE_FILTERS = [
    { key: "all", label: "ALL" },
    { key: "baked", label: "已烘焙" },
    { key: "cached", label: "已缓存" },
    { key: "remote", label: "未拉取" },
  ];
  const stateFilter = ref("all");
  const counts = computed(() => {
    const c = { all: tabs.value.length, baked: 0, cached: 0, remote: 0 };
    for (const tab of tabs.value) c[tab.state ?? "baked"]++;
    return c;
  });

  /** 阵营筛选：null=全阵营；chips 按游戏内阵营序排列，只渲染有条目的阵营 */
  const campFilter = ref(null);
  const campChips = computed(() => {
    const present = new Map();
    for (const tab of tabs.value)
      present.set(
        tab.camp ?? "其他",
        (present.get(tab.camp ?? "其他") ?? 0) + 1,
      );
    const known = CAMP_ORDER.filter((label) => present.has(label));
    const extra = [...present.keys()].filter(
      (label) => !CAMP_ORDER.includes(label),
    );
    return [null, ...known, ...extra].map((key) => ({
      key,
      label: key ?? "全阵营",
      count: key === null ? tabs.value.length : present.get(key),
    }));
  });

  /** 状态到卡片 title 提示语的映射 */
  const STATE_HINTS = {
    baked: "已烘焙 · 点击加载",
    cached: "bundle 已缓存 · 点击解包烘焙",
    remote: "未拉取 · 点击从设备拉取",
  };

  /** 类型筛选：null=全类型；ani/img 标记来自目录条目（spine 名单 / painting 贴图名单） */
  const TYPE_FILTERS = [
    { key: null, label: "ALL" },
    { key: "live2d", label: "Live2D" },
    { key: "ani", label: "Ani" },
    { key: "img", label: "静态" },
  ];
  const typeFilter = ref(null);
  const typeChips = computed(() =>
    TYPE_FILTERS.map((f) => ({
      ...f,
      count:
        f.key === null
          ? tabs.value.length
          : tabs.value.filter((tab) =>
              f.key === "ani"
                ? (tab.ani ?? false)
                : f.key === "img"
                  ? (tab.img ?? false)
                  : (tab.l2d ?? true),
            ).length,
    })),
  );

  /** 筛选行（类型 + 状态 + 阵营 chips）默认收起，搜索栏右侧按钮展开；有档位生效时按钮保持高亮 */
  const showFilters = ref(false);
  const filterActive = computed(
    () =>
      stateFilter.value !== "all" ||
      typeFilter.value !== null ||
      campFilter.value !== null,
  );

  return {
    queryInput,
    query,
    filtered,
    sortMode,
    setSort,
    STATE_FILTERS,
    stateFilter,
    counts,
    campFilter,
    campChips,
    STATE_HINTS,
    TYPE_FILTERS,
    typeFilter,
    typeChips,
    showFilters,
    filterActive,
  };
}
