<script setup>
import { computed, nextTick, onBeforeUnmount, ref, toRef, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import { ArrowDownAZ, ArrowDownWideNarrow, ImageOff, ListFilter, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-vue-next'
import ScrollBar from './ScrollBar.vue'
import { useSkinFilters } from './useSkinFilters.js'
import { setVisibleThumbs, thumbUrls } from '../../mobile/thumbLoader.js'
import { resolveAsset } from '../../platform/assets.js'

const isMobile = Capacitor.isNativePlatform()
const PAGE_SIZE = 48

function thumbSrc(tab) {
  if (tab.thumb) return resolveAsset(tab.thumb)
  return thumbUrls.get(tab.id) ?? null
}

const props = defineProps({
  /** [{ id, label, state, camp, character, typeLabel, thumb, ani, l2d }]，state: baked=资源在盘 / cached=bundle 已拉 / remote=未拉取；camp 为阵营显示名，character 为所属舰名，typeLabel 为舰种显示名（可缺省），thumb 为缩略图 URL */
  tabs: { type: Array, required: true },
  /** v-model：当前选中项 id */
  modelValue: { type: String, default: '' },
  title: { type: String, default: '' },
  /** 皮肤目录尚未生成（首次使用）：置顶引导条，点按钮发起设备侧目录生成 */
  catalogMissing: { type: Boolean, default: false },
  /** 移动端紧凑档：手机横屏视口矮，卡片/搜索/筛选同步收缩（App 传 isMobile） */
  compact: { type: Boolean, default: false },
})

defineEmits(['update:modelValue', 'pull-request', 'generate'])

/** 侧栏开合状态（v-model:open，默认收起靠左缘圆钮拉开；父层可编程拉开，空态提示用） */
const open = defineModel('open', { type: Boolean, default: false })

// 搜索/筛选状态与派生清单全部来自 useSkinFilters（见 useSkinFilters.js）
const {
  query,
  filtered,
  sortMode,
  toggleSort,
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
} = useSkinFilters(toRef(props, 'tabs'))

// 分批渲染上限：切换类型/筛选时只挂载首屏附近 48 张卡片，下滑接近底部自动增量展开，避免千卡同帧重排卡顿
const renderLimit = ref(PAGE_SIZE)
const visibleTabs = computed(() => filtered.value.slice(0, renderLimit.value))
const scrollRef = ref(null)
const listRef = ref(null)
let scrollRaf = 0

function maybeExpandList() {
  const vp = scrollRef.value?.viewport
  if (!vp || renderLimit.value >= filtered.value.length) return
  if (vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 600) {
    renderLimit.value = Math.min(filtered.value.length, renderLimit.value + PAGE_SIZE)
  }
}

function syncVisibleThumbs() {
  maybeExpandList()
  if (!isMobile) return
  if (!open.value) {
    setVisibleThumbs([])
    return
  }
  const vp = scrollRef.value?.viewport
  const ul = listRef.value
  if (!vp || !ul) return
  const vpRect = vp.getBoundingClientRect()
  const topBound = vpRect.top - 300
  const bottomBound = vpRect.bottom + 300
  const visible = []
  for (const li of ul.children) {
    const r = li.getBoundingClientRect()
    if (r.bottom >= topBound && r.top <= bottomBound) {
      const id = li.dataset.thumbId
      if (id) visible.push({ id, alt: li.dataset.thumbAlt || null })
    }
  }
  setVisibleThumbs(visible)
}

function scheduleSync() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    syncVisibleThumbs()
  })
}

watch([typeFilter, stateFilter, campFilter, query, sortMode], () => {
  renderLimit.value = PAGE_SIZE
  const vp = scrollRef.value?.viewport
  if (vp) vp.scrollTop = 0
})

watch([visibleTabs, open], () => {
  nextTick(scheduleSync)
}, { flush: 'post' })

// 名字超宽检测：实测溢出量写入 --roll-shift 并挂 .overflowing，来回滚动展示交由 CSS 动画
function checkRoll(el) {
  const over = el.scrollWidth - el.clientWidth
  if (over > 1) {
    el.classList.add('overflowing')
    el.style.setProperty('--roll-shift', `${-over - 6}px`)
  } else {
    el.classList.remove('overflowing')
  }
}

const rollObserver = new ResizeObserver((entries) => {
  for (const entry of entries) checkRoll(entry.target)
})

onBeforeUnmount(() => {
  rollObserver.disconnect()
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  if (isMobile) setVisibleThumbs([])
})

const vRoll = {
  mounted(el) {
    rollObserver.observe(el)
  },
  unmounted(el) {
    rollObserver.unobserve(el)
  },
}
</script>

<template>
  <aside class="side-tabs" :class="{ collapsed: !open, compact }">
    <!-- 面板：蒙板式浮层，收起时整体滑出左缘；标题/搜索固定，筛选与列表同区滚动（下滑后靠悬浮 top 按钮回顶） -->
    <div class="panel">
      <h2 v-if="title" class="title">{{ title }}</h2>
      <div class="search-row">
        <div class="search">
          <Search class="search-icon" :size="15" />
          <input v-model="query" type="text" placeholder="搜索皮肤…" spellcheck="false" @keydown.enter="$event.target?.blur()" />
          <button v-if="query" class="clear" type="button" title="清空搜索" @click="query = ''">
            <X :size="14" />
          </button>
        </div>
        <button class="sort-toggle" :class="{ on: sortMode === 'newest' }" type="button"
          :title="sortMode === 'newest' ? '当前：最新优先（点击切换名称排序）' : '当前：名称排序（点击切换最新优先）'"
          @click="toggleSort">
          <ArrowDownWideNarrow v-if="sortMode === 'newest'" :size="15" />
          <ArrowDownAZ v-else :size="15" />
          <span>{{ sortMode === 'newest' ? '最新' : '名称' }}</span>
        </button>
        <button class="filter-toggle" :class="{ on: showFilters || filterActive }" type="button" title="状态与阵营筛选"
          @click="showFilters = !showFilters">
          <ListFilter :size="15" />
        </button>
      </div>
      <!-- 目录缺失引导：置顶横条，生成入口（完成后由父层重拉目录，横条随 missing 翻转消失） -->
      <div v-if="catalogMissing" class="catalog-missing">
        <p>皮肤目录尚未生成，生成后展示全部皮肤（需 adb 设备）</p>
        <button class="generate" type="button" @click="$emit('generate')">生成皮肤目录</button>
      </div>
      <ScrollBar ref="scrollRef" :inset="24" top-button @scroll="scheduleSync">
        <div class="filters-wrap" :class="{ open: showFilters }">
          <div class="filters-inner">
            <div class="filter-group">
              <span class="group-label">类型</span>
              <div class="chips">
                <button v-for="f in typeChips" :key="f.key ?? 'all-types'" class="chip"
                  :class="{ on: typeFilter === f.key }" type="button" @click="typeFilter = f.key">
                  {{ f.label }} <span class="count">{{ f.count }}</span>
                </button>
              </div>
            </div>
            <div class="filter-group">
              <span class="group-label">状态</span>
              <div class="chips">
                <button v-for="f in STATE_FILTERS" v-show="f.key === 'all' || counts[f.key]" :key="f.key" class="chip"
                  :class="{ on: stateFilter === f.key }" type="button" @click="stateFilter = f.key">
                  <i v-if="f.key !== 'all'" class="dot" :class="f.key" />{{ f.label }}
                  <span class="count">{{ counts[f.key] }}</span>
                </button>
              </div>
            </div>
            <div class="filter-group">
              <span class="group-label">阵营</span>
              <div class="chips">
                <button v-for="c in campChips" :key="c.key ?? 'all-camps'" class="chip"
                  :class="{ on: c.key === null ? campFilter === null : campFilter === c.key }" type="button"
                  @click="campFilter = campFilter === c.key ? null : c.key">
                  {{ c.label }} <span class="count">{{ c.count }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
        <ul v-if="filtered.length" ref="listRef" class="list">
          <li v-for="tab in visibleTabs" :key="tab.id" :data-thumb-id="tab.id" :data-thumb-alt="tab.alt || ''">
            <slot name="item" :tab="tab" :active="tab.id === modelValue">
              <button class="card" :class="{ active: tab.id === modelValue }" type="button"
                :title="`${tab.label ?? tab.id}（${tab.id}）· ${STATE_HINTS[tab.state ?? 'baked']}`"
                @click="(tab.state ?? 'baked') === 'baked' ? $emit('update:modelValue', tab.id) : $emit('pull-request', tab)">
                <span class="portrait">
                  <img v-if="thumbSrc(tab)" class="thumb" :src="thumbSrc(tab)" alt="" loading="lazy" decoding="async" />
                  <ImageOff v-else class="no-thumb" :size="26" />
                  <i v-if="tab.state" class="dot" :class="tab.state" />
                  <span class="label-wrap">
                    <span class="label" v-roll><span class="roll">{{ tab.label ?? tab.id }}</span></span>
                    <span v-if="tab.character" class="character" v-roll><span class="roll">{{ tab.character }}{{ tab.typeLabel ? `（${tab.typeLabel}）` : '' }}</span></span>
                  </span>
                </span>
              </button>
            </slot>
          </li>
        </ul>
        <!-- 空态文案只在确有清单可筛时出现（目录未生成且无烘焙产物时由引导条兜底，不显示） -->
        <p v-else-if="tabs.length" class="empty">无匹配皮肤</p>
      </ScrollBar>
    </div>
    <!-- 把手：垂直居中骑在左缘，收起后仍留在屏幕内供拉开 -->
    <button class="toggle" type="button" :title="open ? '收起侧栏' : '展开侧栏'" @click="open = !open">
      <PanelLeftClose v-if="open" :size="36" />
      <PanelLeftOpen v-else :size="36" />
    </button>
  </aside>
</template>

<style scoped>
.side-tabs {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 10;
  width: 60%;
  transform: translateX(0);
  transition: transform 0.25s ease;
  user-select: none;
}

.side-tabs.collapsed {
  transform: translateX(-100%);
}

.panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-right: 1px solid rgba(255, 255, 255, 0.06);
  background: rgba(16, 16, 20, 0.72);
  backdrop-filter: blur(12px);
}

/* 把手骑在面板右缘（即侧栏与舞台的分界线），随面板一起滑动；圆角矩形，向内伸 24px 不与滚动条重叠 */
.toggle {
  position: absolute;
  top: 50%;
  right: -24px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: rgba(16, 16, 20, 0.72);
  backdrop-filter: blur(12px);
  color: #8a8a93;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.toggle:hover {
  background: rgba(35, 35, 44, 0.9);
  color: #e8e8ee;
}

/* 标题：居中 + 灰底横带分区 */
.title {
  margin: 0 0 14px;
  padding: 10px 16px;
  background: #202028;
  color: #8a8a93;
  font: 600 14px/1.4 system-ui, sans-serif;
  text-align: center;
  letter-spacing: 0.08em;
}

/* 搜索行：输入条 + 筛选胶囊并排 */
.search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 20px 18px;
}

/* 搜索框：对齐卡片主题的圆角输入条，实底不透出模型画面 */
.search {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: #1c1c23;
  transition: border-color 0.15s;
}

.search:focus-within {
  border-color: #4fc08d;
}

.search-icon {
  flex: none;
  margin-left: 10px;
  color: #8a8a93;
}

.search input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border: none;
  outline: none;
  background: transparent;
  color: #e8e8ee;
  font: 500 14px/1.4 system-ui, sans-serif;
}

.search input::placeholder {
  color: #6a6a73;
}

/* 清空钮：仅在输入非空时出现 */
.search .clear {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-right: 6px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #8a8a93;
  cursor: pointer;
  transition: color 0.15s;
}

.search .clear:hover {
  color: #e8e8ee;
}

.empty {
  padding: 24px 20px;
  color: #6a6a73;
  font: 500 14px/1.4 system-ui, sans-serif;
  text-align: center;
}

/* 目录缺失引导条：对齐筛选分组的小标题横带 + 主题色按钮 */
.catalog-missing {
  margin: 0 20px 18px;
  padding: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  background: #1c1c23;
  text-align: center;
}

.catalog-missing p {
  margin: 0 0 10px;
  color: #8a8a93;
  font: 500 13px/1.5 system-ui, sans-serif;
}

.catalog-missing .generate {
  padding: 8px 18px;
  border: 1px solid #4fc08d;
  border-radius: 10px;
  background: #4fc08d;
  color: #0e2016;
  font: 600 13px/1.4 system-ui, sans-serif;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}

.catalog-missing .generate:hover {
  border-color: #66d4a5;
  background: #66d4a5;
}

/* 筛选行容器：grid 0fr->1fr 做展开/收起高度过渡（阵营 chips 换行高度不定） */
.filters-wrap {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition: grid-template-rows 0.25s ease, opacity 0.25s ease;
}

.filters-wrap.open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.filters-inner {
  min-height: 0;
  overflow: hidden;
}

/* 筛选分组：小标题 + chips 行，组间留白拉开分区 */
.filter-group {
  margin: 0 20px 18px;
}

/* 分组标题：负边距通到面板两缘，做成居中灰底横带分隔 */
.group-label {
  display: block;
  margin: 0 -20px 10px;
  padding: 6px 20px;
  background: #202028;
  color: #8a8a93;
  font: 600 13px/1.2 system-ui, sans-serif;
  text-align: center;
  letter-spacing: 0.1em;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 状态筛选 chips：档位标签 + 计数徽章，实底不透出模型画面，圆点兼作卡片状态图例 */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 9px;
  background: #1c1c23;
  color: #a8a8b2;
  font: 600 13px/1.4 system-ui, sans-serif;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.chip:hover {
  border-color: rgba(255, 255, 255, 0.22);
  background: #26262e;
  color: #e8e8ee;
}

/* 选中档：主题色实底填充 + 深色文字，远看也一眼可辨 */
.chip.on {
  border-color: #4fc08d;
  background: #4fc08d;
  color: #0e2016;
}

.chip .count {
  padding: 0 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.09);
  color: inherit;
  font-weight: 700;
  font-size: 11.5px;
  line-height: 18px;
}

.chip.on .count {
  background: rgba(0, 0, 0, 0.22);
}

/* 选中档上状态圆点转深色，避免绿底上原色不可辨 */
.chip.on .dot.baked {
  background: rgba(0, 0, 0, 0.55);
}

.chip.on .dot.cached,
.chip.on .dot.remote {
  border-color: rgba(0, 0, 0, 0.55);
}

/* 筛选与排序开关：与搜索框同圆角，实底不透出模型画面；激活时高亮主题色 */
.sort-toggle {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 36px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: #1c1c23;
  color: #8a8a93;
  font: 600 12px/1 system-ui, sans-serif;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.sort-toggle:hover {
  background: #26262e;
  border-color: rgba(255, 255, 255, 0.2);
  color: #e8e8ee;
}

.sort-toggle.on {
  border-color: #4fc08d;
  background: rgba(79, 192, 141, 0.08);
  color: #4fc08d;
}

.filter-toggle {
  flex: none;
  display: grid;
  place-items: center;
  width: 38px;
  height: 36px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: #1c1c23;
  color: #8a8a93;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.filter-toggle:hover {
  background: #26262e;
  border-color: rgba(255, 255, 255, 0.2);
  color: #e8e8ee;
}

.filter-toggle.on {
  border-color: #4fc08d;
  background: rgba(79, 192, 141, 0.08);
  color: #4fc08d;
}

/* 资源状态圆点：实心绿=在盘可加载，空心绿=bundle 已缓存，空心灰=未拉取 */
.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot.baked {
  background: #197a30;
}

.dot.cached {
  border: 1.5px solid #4fc08d;
}

.dot.remote {
  border: 1.5px solid #55555e;
}

/* 卡片网格：竖版立绘卡（对齐游戏换装列表），列数随面板宽度自适应，
   列下限随视口收缩（手机横屏约 146px、桌面保持 180px）且不超出容器宽 */
.list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(clamp(140px, 16vw, 180px), 100%), 1fr));
  gap: 0.75rem;
  padding: 0.25rem 1.25rem 1.5rem;
  list-style: none;
}

.card {
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  overflow: hidden;
  background: #1c1c23;
  color: #8a8a93;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.card:hover {
  border-color: rgba(255, 255, 255, 0.2);
}

/* 选中档：主题色描边 + 淡绿外发光，实底状态由立绘与名字条承载 */
.card.active {
  border-color: #4fc08d;
  box-shadow: 0 0 0 1px #4fc08d;
}

/* 立绘位：游戏 dock 卡 ship_icon 视口同比例（216:289，缩略图 320×428 烘焙盒 =
   脸槽位锚定取景窗，整窗恰好放满；无脸槽位条目由烘焙端回退场景框/整幅，cover 兜底）；
   无缩略图条目居中 image-off 占位 */
.portrait {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 216 / 289;
  background: #1c1c23;
}

.thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
}

.no-thumb {
  position: absolute;
  inset: 0;
  margin: auto;
  color: #4a4a52;
}

/* 状态圆点叠在立绘右上角，垫深底保证绿/灰圆点在亮立绘上可辨 */
.card .dot {
  position: absolute;
  top: 8px;
  right: 8px;
  box-shadow: 0 0 0 3px rgba(16, 16, 20, 0.55);
}

/* 名字条压图底（游戏同款）：上淡下深的渐变垫，中段先起底色保证亮立绘上文字可辨 */
.label-wrap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 30px 10px 8px;
  background: linear-gradient(rgba(16, 16, 20, 0),
      rgba(16, 16, 20, 0.78) 45%,
      rgba(16, 16, 20, 0.98));
}

.label {
  overflow: hidden;
  color: #e8e8ee;
  font: 600 14px/1.3 system-ui, sans-serif;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
}

/* 角色小字：皮肤所属舰名，弱化灰阶但带投影保证亮立绘上可辨 */
.character {
  overflow: hidden;
  color: #a8a8b2;
  font: 500 12px/1.4 system-ui, sans-serif;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
}

/* 超宽名字来回滚动：位移量是 v-roll 实测的溢出值，端点各停留一段便于读全名；
   内层 .roll 承担位移（外层 transform 会连裁剪框一起搬走），滚动态关掉省略号 */
.label.overflowing,
.character.overflowing {
  text-overflow: clip;
}

.overflowing .roll {
  display: inline-block;
  animation: roll 9s ease-in-out infinite;
}

/* 移动端紧凑档（compact）：手机横屏视口矮，目录卡列宽下限、名字条、搜索与筛选
   同步收缩，一屏容下更多条目；桌面不挂 compact 类，尺寸原样 */
.compact .list {
  grid-template-columns: repeat(auto-fill, minmax(min(clamp(96px, 11vw, 116px), 100%), 1fr));
  gap: 0.5rem;
  padding: 0.25rem 0.75rem 1rem;
}

.compact .label {
  font: 600 11px/1.3 system-ui, sans-serif;
}

.compact .character {
  font: 500 10px/1.4 system-ui, sans-serif;
}

.compact .label-wrap {
  padding: 24px 8px 6px;
}

.compact .card .dot {
  top: 6px;
  right: 6px;
}

.compact .title {
  margin: 0 0 10px;
  padding: 7px 12px;
  font: 600 12px/1.4 system-ui, sans-serif;
}

.compact .search-row {
  margin: 0 12px 12px;
}

.compact .search input {
  padding: 6px 8px;
  font: 500 12px/1.4 system-ui, sans-serif;
}

.compact .filter-toggle {
  width: 32px;
  height: 30px;
}

.compact .chips {
  gap: 6px;
}

.compact .chip {
  padding: 4px 10px;
  font: 600 12px/1.4 system-ui, sans-serif;
}

.compact .chip .count {
  padding: 0 6px;
  font-size: 10.5px;
  line-height: 16px;
}

.compact .filter-group {
  margin: 0 12px 12px;
}

.compact .group-label {
  margin: 0 -12px 8px;
  padding: 5px 12px;
  font: 600 12px/1.2 system-ui, sans-serif;
}

@keyframes roll {
  0%, 20% {
    transform: translateX(0);
  }

  45%, 65% {
    transform: translateX(var(--roll-shift, 0px));
  }

  90%, 100% {
    transform: translateX(0);
  }
}
</style>
