<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import FormToggle from './components/FormToggle.vue'
import Stage from './components/stage/Stage.vue'
import PullDialog from './components/PullDialog.vue'
import CacheDialog from './components/CacheDialog.vue'
import SkinTab from './components/sidebar/SkinTab.vue'
import StateTab from './components/sidebar/StateTab.vue'
import { CATALOG, MODELS, TRIGGER_LABELS, TRIGGER_ORDER, campLabel, loadCatalog, loadModels, typeLabel } from './catalog'
import './mobile/platform.js'
import { ensureSkin } from './mobile/extractor.js'
import { fileStore } from './mobile/fileStore.js'
import { catalogStatus } from './mobile/catalog.js'
import {
  getDeviceContext,
  manifestLoading,
  markReady,
  unmarkReadyBySessions,
  waitManifestReady,
} from './mobile/manifest.js'

import { kickThumbWarm } from './platform/thumbWarm.js'

const isMobile = Capacitor.isNativePlatform()

const activeId = ref(MODELS[0]?.id ?? '')

/** 皮肤列表侧栏开合（v-model 转给 SkinTab；空态提示的「打开皮肤列表」按钮编程拉开） */
const skinListOpen = ref(false)

/**
 * 形态状态（游戏主界面同款语义，两个正交状态）：dynamicOn=动态立绘开关（游戏
 * SHIP_FLAG_L2D/SP 一体控制，关=展示当前形态侧的静态退化立绘），formSide=形态侧
 * （'l2d'=基底目录，'ani'=altPaintings[0] 侧；基底可为 L2D 或 spine——ani↔ani 双形态
 * 是两条独立动态皮肤 bundle 互切，如 yunlong_2/3）。动态开挂当前侧动态、关挂当前侧静态。
 * activeId 恒为目录基底 painting（侧栏高亮锚点）。
 * 不做跨会话记忆：换皮肤/重开一律回动态基底形态（游戏默认态）。
 */
const dynamicOn = ref(true)
const formSide = ref('l2d')
const activeEntry = computed(() => CATALOG.entries.find((e) => e.painting === activeId.value))
const altModel = computed(() => MODELS.find((m) => m.id === activeEntry.value?.altPaintings?.[0]))
const isDual = computed(() =>
  !!(activeEntry.value?.ani && activeEntry.value?.altPaintings?.length),
)
/** 侧位静态模型查找：<id>.image.json 与动态产物共存时可用（scanModels 的 staticUrl） */
const staticOf = (id) => {
  const m = MODELS.find((m) => m.id === id)
  return m?.staticUrl ? { id: m.id, name: m.name, url: m.staticUrl } : null
}
/** 当前形态侧的静态退化（游戏对每套动态形态各烘一份，双形态即两份） */
const staticModel = computed(() =>
  staticOf(formSide.value === 'ani' ? altModel.value?.id : activeId.value),
)
/** 静态退化可用性：任一侧产物在盘，或目录标记 static 未烘焙也可开拉取链——决定开关是否出现 */
const staticAvailable = computed(() =>
  !!staticModel.value || !!staticOf(altModel.value?.id) || !!activeEntry.value?.static,
)
const isMulti = computed(() => isDual.value || staticAvailable.value)
/** 形态侧段位（双形态才有）：key 承载形态语义、label 承载显示文案，随基底类型取 L2D/ANI 或双 ANI */
const sideSegments = computed(() => {
  const segments = [{ key: 'l2d', label: (activeEntry.value?.l2d ?? true) ? 'L2D' : 'ANI' }]
  if (isDual.value) segments.push({ key: 'ani', label: 'ANI' })
  return segments
})
const activeModel = computed(() => {
  // 动态关且当前侧退化在盘 → 静态；退化缺失退回动态不白屏
  if (!dynamicOn.value && staticModel.value) return staticModel.value
  if (formSide.value === 'ani' && altModel.value) return altModel.value
  return MODELS.find((m) => m.id === activeId.value)
})

function sessionIdOf(url) {
  if (typeof url !== 'string' || !url.startsWith('siren://')) return null
  const slash = url.indexOf('/', 'siren://'.length)
  return slash > 0 ? url.slice('siren://'.length, slash) : null
}

function pruneMobileSessions(extraSessionId = null) {
  if (!isMobile) return
  const keep = new Set()
  if (extraSessionId) keep.add(extraSessionId)
  const protectIds = [activeId.value, ...(activeEntry.value?.altPaintings ?? [])].filter(Boolean)
  for (const pid of protectIds) {
    const m = MODELS.find((x) => x.id === pid)
    const sid = sessionIdOf(m?.url)
    if (sid) {
      keep.add(sid)
      fileStore.touch(sid)
    }
  }
  const evicted = fileStore.evictUnused(keep, 6)
  if (evicted.length) unmarkReadyBySessions(evicted)
}

watch(activeId, () => {
  // 换皮肤一律回到动态基底形态（游戏默认态；不跨会话记忆形态选择）
  dynamicOn.value = true
  formSide.value = 'l2d'
  pruneMobileSessions()
})

/** 待拉取确认的皮肤条目（SkinTab 灰色条目/形态开关点击时设置，PullDialog 关闭时清空）；form 标记发起来源（'ani' = 形态开关的 spine 侧按需拉取，'static' = 动态开关的静态侧按需拉取） */
const pullTarget = ref(null)
/** 目录生成浮层开关（SkinTab 引导条发起，catalog 模式复用 PullDialog） */
const catalogDialog = ref(false)

function closePullDialog() {
  pullTarget.value = null
  catalogDialog.value = false
  mobileError.value = null
}

/** 目录生成完成：重拉目录，侧栏从已烘焙回退清单翻转为全量目录；预热档开着即发首轮
 * dock 卡预热（platform/thumbWarm.js）——「初次使用拉全」的入口，不等周期兜底 */
async function onCatalogGenerated() {
  catalogDialog.value = false
  await loadCatalog()
  kickThumbWarm()
}

/** 切换过渡进行中禁点（形态段位与动态开关共用） */
const switching = ref(false)

/**
 * 幕布换挂（无转场动画的切换共用）：换挂发生在不透明黑幕后，挂载总入口收场撤幕
 * （stage/mount.js settle），15s 兜底防挂载链异常滞留黑幕；apply 在黑幕后落形态状态。
 * 过渡播放期间用户可能已切走皮肤：本挂载已被换肤挂载按序号令牌压过，不把形态写到别的皮肤头上
 */
async function curtainSwap(apply) {
  switching.value = true
  const id = activeId.value
  try {
    stageRef.value?.curtain(true)
    setTimeout(() => stageRef.value?.curtain(false), 15000)
    await new Promise((r) => setTimeout(r, 300))
    apply()
    if (activeId.value !== id) return
  } finally {
    switching.value = false
  }
}

/**
 * 动态立绘开关（游戏 SHIP_FLAG_L2D/SP 一体语义）：动态设置不是换装，不走转场动画链，
 * 双向（动态↔静态）都黑幕换挂。开=当前形态侧动态，关=当前形态侧静态退化。
 */
async function setDynamic(on) {
  if (switching.value || on === dynamicOn.value) return
  const entry = activeEntry.value
  if (!entry || (!on && !staticAvailable.value)) return
  // 静态退化未烘焙：走按需拉取链（拉当前侧动态 id，烘焙随主形态一次产出静态侧）；
  // 经统一分流（App 内直接提取，桌面弹 PullDialog），不得直置 pullTarget——
  // 那会让移动端弹出桌面 adb 确认浮层
  if (!on && !staticModel.value) {
    onPullRequest({
      id: formSide.value === 'ani' ? entry.altPaintings[0] : activeId.value,
      label: `${entry.name}（静态形态）`,
      form: 'static',
    })
    return
  }
  await curtainSwap(() => {
    dynamicOn.value = on
  })
}

/**
 * 形态切换编排（形态段位入口，L2D↔spine 与 spine↔spine 双形态共用）：动态开=置揭幕
 * 闸门后换挂提前开跑，目标形态的加载与换出动画（各形态自身的 change_out）全程并行；
 * 换出播完 releaseReveal 放行，挂载链收旧换新并在揭幕瞬间起播换入组（进侧按类型
 * login/change_in）——换出动画在前收尾，换入动画随揭幕播放，两段之间无"加载模型中"
 * 空窗。换出期间旧模型定格在收尾姿态（_holdPose 窗口保持到闸门放行），引擎不回 idle。
 * 两侧组名缺失/被拦都退化为直接换挂（playAndWait 立即返回，闸门照常放行）。
 * 动态关=游戏语义切到另一形态的静态退化立绘，黑幕换挂。
 */
async function setSide(next) {
  if (switching.value || next === formSide.value || (next !== 'l2d' && next !== 'ani')) return
  const entry = activeEntry.value
  if (!entry) return
  // 目标侧缺产物走按需拉取链：动态侧未烘焙（或动态关而其静态退化未副烘），烘完接着切；
  // 经统一分流，理由同 setDynamic
  if (next === 'ani' && (!altModel.value || (!dynamicOn.value && !staticOf(altModel.value?.id)))) {
    onPullRequest({ id: entry.altPaintings[0], label: `${entry.name}（Ani 形态）`, form: 'ani' })
    return
  }
  if (!dynamicOn.value) {
    await curtainSwap(() => {
      formSide.value = next
    })
    return
  }
  switching.value = true
  const id = activeId.value
  stageRef.value?.holdReveal()
  try {
    // 换装转场覆盖层（change_skin.action 指名，如 jianwu 的 jianwu3c）：全屏 cutscene，
    // 骨架事件 action=黑幕换挂时机、finish=换入动画时机；未烘焙退化为模型自身
    // change_out 单发链。方向序取目标形态 painting 的配置——游戏 ChangeSkinMgr.play
    // 传目标皮肤 id（切进谁的房间就放谁的 index，change_N 与之同源）
    const targetPainting = next === 'ani' ? entry.altPaintings[0] : entry.painting
    const cs = entry.changeSkins?.[targetPainting]
    const fromPainting = formSide.value === 'ani' ? entry.altPaintings[0] : entry.painting
    const overlay = cs ? await stageRef.value?.playChangeSkin(cs.action, cs.index) : null
    if (overlay) {
      // 游戏语义（ChangeSkinMgr 事件驱动）：`action` 事件=黑幕换挂时机，`finish` 事件=
      // 放换入动画（change_in 缺失回落 login），覆盖层在 finish 后再留一拍才拆。
      // 揭幕即 login 会和转场后半段叠着播，故换入动画压在 finish 之后
      formSide.value = next
      await overlay.swap
      stageRef.value?.releaseReveal()
      await overlay.finished
      if (activeId.value === id) {
        stageRef.value?.playChangeIn('change_in')
        // 回填预热缓存：下次切换走反方向，预热来时形态的转场配置
        const back = entry.changeSkins?.[fromPainting]
        if (back) stageRef.value?.warmChangeSkin(back.action)
      }
    } else {
      // playAndWait 捕获换出钩子须先于挂载链清钩子（mount 置空 _spineTransition 等），
      // 所以先取 promise 再置 formSide 开挂；watcher 是微任务，挂载同步段消费 _entryGroup
      // 之前 setEntryGroup 一定已登记。
      // 换入组按进侧类型：spine 侧游戏语义 change_in→login 两级（挂载链内置回落）——
      // L2D→ANI 走 login（基线编排），ani↔ani 走 change_in（进侧是另一套 spine 皮肤）
      const outDone = stageRef.value?.playAndWait('change_out')
      stageRef.value?.setEntryGroup?.(
        next === 'ani' && (activeEntry.value?.l2d ?? true) ? 'login' : 'change_in',
      )
      formSide.value = next
      if (await outDone) {
        // 换出动画收尾即揭幕（闸门由 finally 放行）
      } else {
        // 换出动画缺失（如 yunlong_2→3）：黑幕亮起盖住换挂，对齐游戏对缺动画方向
        // 的黑屏再亮起处理。闸门在 finally 放行，换挂发生在不透明黑幕后，挂载总入口
        // 收场时撤幕；15s 兜底防挂载链异常滞留黑幕
        stageRef.value?.curtain(true)
        setTimeout(() => stageRef.value?.curtain(false), 15000)
        await new Promise((r) => setTimeout(r, 300))
      }
    }
    // 过渡播放期间用户可能已切走皮肤：丢弃本次切换（本挂载已被换肤挂载按序号令牌
    // 压过，闸门放行后自行销毁），不把形态写到别的皮肤头上
    if (activeId.value !== id) return
  } finally {
    stageRef.value?.releaseReveal()
    switching.value = false
  }
}

// App 内提取：产物直接进内存 FileStore（cacheDir 透明加速），不经桌面 PullDialog 的
// adb 流程；进度走 PullDialog 的 mobile 模式（跳过设备确认直进进度态，浮层锁死防乱点）
const extracting = ref(false)
/** PullDialog mobile 进度（{ percent, label }，percent null = 不定态） */
const extractProgress = ref(null)
/** PullDialog mobile 错误消息（非 null 转错误态） */
const mobileError = ref(null)
/** 重试目标：mobile 错误态「重试」按钮重跑上一次拉取 */
let lastMobileTarget = null

async function pullMobile(target) {
  if (extracting.value) return
  const id = target.id
  const form = target.form
  lastMobileTarget = target
  extracting.value = true
  mobileError.value = null
  extractProgress.value = { percent: null, label: '读取 bundle…' }
  pullTarget.value = target // target 置真即开 PullDialog（mobile 直进进度态）
  try {
    const ctx = getDeviceContext()
    const waitContext = !ctx && manifestLoading.value
      ? async () => {
        extractProgress.value = { percent: null, label: '正在连接设备索引…' }
        await waitManifestReady()
        return getDeviceContext()
      }
      : null
    // 双形态配对展开（对齐桌面 pull_bundles 整组拉取）：点名任一侧即基底+alt 整组
    // 提取，各侧静态退化随主形态副烘；已就绪侧走缓存水合秒级返回。alt 侧不跟拉的
    // 话切形态时才发现没资源，还得再等一轮提取；离线时仅加载本地已缓存侧
    const catEntry = CATALOG.entries.find(
      (e) => e.painting === id || e.altPaintings?.includes(id),
    )
    const group = (ctx || waitContext) && catEntry
      ? [catEntry.painting, ...(catEntry.altPaintings ?? [])]
      : [id]
    let lastSessionId = null
    for (let i = 0; i < group.length; i++) {
      const gid = group[i]
      const suffix = group.length > 1 ? `（${i + 1}/${group.length}）` : ''
      const { sessionId, virtualRoot, meta } = await ensureSkin(
        gid,
        getDeviceContext(),
        (pct, label) => {
          // 整组宏进度：第 i 个皮肤的 0-100 均分进组窗口，皮肤间不回卷
          extractProgress.value = {
            percent: Math.round((i * 100 + pct) / group.length),
            label: `${label}${suffix}`,
          }
        },
        waitContext,
      )
      lastSessionId = sessionId
      // 入口文件按产物形态：L2D 是 model3.json，spine 是 spine.json，静态立绘是 image.json（changeskin 不进侧栏）；
      // 静态退化产物在会话内时随条目登记 staticUrl（动态立绘开关据挂当前侧静态）；
      // 侧栏缩略图在会话内时随条目登记 thumb（SkinTab 竖版卡立绘位）
      const entryFile = meta.type === 'spine' ? `${gid}.spine.json`
        : meta.type === 'image' ? `${gid}.image.json` : `${gid}.model3.json`
      markReady(gid, gid === id ? (target.label ?? gid) : gid, `${virtualRoot}${entryFile}`,
        meta.image && meta.type !== 'image' ? `${virtualRoot}${gid}.image.json` : null,
        meta.thumb ? `${virtualRoot}${gid}.thumb.png` : null)
    }
    // 提取完成收浮层再走形态续接（切形态的转场不该被浮层盖着）
    pullTarget.value = null
    extractProgress.value = null
    // 形态开关发起的拉取（form:'ani'=切 alt 侧 / form:'static'=关动态立绘）按当前皮肤
    // 停留处接着走，停留处已换走则只登记不切
    const entry = CATALOG.entries.find((e) => e.painting === activeId.value)
    if (form === 'ani' && entry?.altPaintings?.includes(id)) await setSide('ani')
    else if (form === 'static' && (id === activeId.value || entry?.altPaintings?.includes(id))) await setDynamic(false)
    else if (!form) activeId.value = id
    pruneMobileSessions(lastSessionId)
  } catch (e) {
    console.error('[pull] 提取失败', e?.message ?? e, e?.stack ?? '')
    // 转错误态（浮层保持，可关闭或重试）；extractProgress 不清，关浮层时一并清
    mobileError.value = e?.message ?? String(e)
  } finally {
    extracting.value = false
  }
}

/** mobile 错误态重试：重跑上一次拉取目标 */
function onMobileRetry() {
  if (lastMobileTarget) pullMobile(lastMobileTarget)
}

/** 拉取入口分流：App 内走内存提取，桌面走 PullDialog 确认（adb 拉取 + 烘焙落盘） */
function onPullRequest(target) {
  if (isMobile) pullMobile(target)
  else pullTarget.value = target
}

/** 烘焙完成：刷新清单拿新皮肤的 url。侧栏发起的按 painting 选中加载；形态开关发起的
 * （form:'ani'=切 alt 侧 / form:'static'=关动态立绘）按当前皮肤停留处接着走，停留处已换走则只刷新清单不选中 */
async function onBaked(id) {
  await loadModels()
  const form = pullTarget.value?.form
  pullTarget.value = null
  const entry = CATALOG.entries.find((e) => e.painting === activeId.value)
  if (form === 'ani' && entry?.altPaintings?.includes(id)) await setSide('ani')
  else if (form === 'static' && (id === activeId.value || entry?.altPaintings?.includes(id))) await setDynamic(false)
  else if (!form) activeId.value = id
}

/**
 * 侧栏吃全量目录（catalog 是已烘焙清单的超集）：state 标记资源在盘情况
 * （baked 绿点可点直接加载 / cached 已拉待烘焙 / remote 需从设备拉取），
 * 非 baked 点击走拉取确认。baked 判据以本地清单实时为准（烘焙后 loadModels
 * 刷新即转绿，不等目录重拉）；目录拉取失败回退为只显示已烘焙清单。
 */
const bakedIds = computed(() => new Set(MODELS.map((m) => m.id)))
// 已烘焙条目的侧栏缩略图（烘焙端随立绘产出，清单带 thumb URL）
const thumbs = computed(() => new Map(MODELS.filter((m) => m.thumb).map((m) => [m.id, m.thumb])))
const tabs = computed(() =>
  CATALOG.entries.length
    ? CATALOG.entries.map((e) => ({
      id: e.painting,
      label: e.name,
      state: bakedIds.value.has(e.painting) ? 'baked' : (e.state ?? 'remote'),
      camp: campLabel(e.camp),
      // 皮肤所属角色（舰名，目录生成端从 ship_data_statistics 烘焙）：搜索匹配与卡片标注用
      character: e.character ?? '',
      // 舰种显示名（type 码经常量表映射）：卡片舰名后缀，未收录码不缀
      typeLabel: typeLabel(e.type),
      thumb: thumbs.value.get(e.painting) ?? null,
      // 上架计数器与初始立绘标记：「最新」排序数据源（目录未重生成时两值缺省，排序退化为名称序）
      shopId: e.shop_id ?? 0,
      defaultSkin: !!e.default_skin,
      // 形态标记：ani=有 spine 版本，img=纯静态立绘；l2d 缺省真（目录条目缺省来自 live2d 索引）；alt=双形态另一侧 bundle 名
      ani: e.ani ?? false,
      l2d: e.l2d ?? true,
      img: e.img ?? false,
      alt: e.altPaintings?.[0] ?? null,
      // 搜索键预计算（空间换时间）：显示名/舰名/id 合一的小写串（\n 分隔防跨字段命中），
      // 全量目录逐键筛选不再逐条 toLowerCase 拼串
      search: `${e.name ?? ''}\n${e.character ?? ''}\n${e.painting}`.toLowerCase(),
    }))
    : MODELS.map((m) => ({ id: m.id, label: m.name, state: 'baked', camp: '其他', character: '', typeLabel: undefined, thumb: m.thumb ?? null, ani: false, l2d: true, img: m.type === 'image', alt: null, shopId: 0, defaultSkin: false, search: `${m.name ?? ''}\n${m.id}`.toLowerCase() })),
)

const stageRef = ref(null)
onMounted(() =>
  console.info(`[perf] App 首帧渲染完成（含侧栏全量列表） ${Math.round(performance.now())}ms`),
)
/** 当前模型的可触发动作组（由舞台加载后上报）与最近一次触发项 */
const triggers = ref([])
/** 档案页词条按钮清单（<id>.profile.json 上报）：存在时面板以词条为准 */
const profileEntries = ref(null)
const activeTrigger = ref('')
/** 舞台加载完成上报：刷新触发面板。换入动画（change_in/login）不再走挂载后补播——
 * 由挂载链消费 setEntryGroup 登记的换入组，揭幕瞬间起播 */
function onStageMotions(ids, entries) {
  triggers.value = ids
  profileEntries.value = entries ?? null
  // 双形态皮肤预热换装转场覆盖层：首切零停顿（无预热时覆盖层加载有数百毫秒空窗）。
  // 预热目标 = 切换方向的目标形态（反方向侧）的转场配置。形态切换进行中不预热——
  // 挂载完成恰逢转场播放中，此刻重新解析骨架会把转场卡出可见顿帧
  const entry = CATALOG.entries.find((e) => e.painting === activeId.value)
  const targetPainting = formSide.value === 'ani' ? activeId.value : entry?.altPaintings?.[0]
  const cs = entry?.changeSkins?.[targetPainting]
  if (cs && !switching.value) stageRef.value?.warmChangeSkin(cs.action)
}
/**
 * 状态触发面板清单。烘焙了 profile.json 的皮肤（extract.js 的档案页滤网产物）：
 * 词条按钮为准（游戏档案页同款滤网，profile_index 序；模型没有对应动作组的词条
 * 点击 no-op，与游戏 TrustConfig 的行为一致），非词条动作组（touch_idle/touch_drag/
 * idle/change_* 等游戏档案页没有的）不出现。未烘焙的皮肤回退全量动作组清单：
 * effect 例外——它是 ambient.js 采样叠加的常驻氛围层，既非事件也无台词，不进面板。
 * 按 TRIGGER_ORDER 排列，未收录的排末尾。
 */
const AMBIENT_GROUPS = new Set(['effect'])
const triggerItems = computed(() => {
  if (profileEntries.value) {
    return profileEntries.value.map((e) => {
      // Ex 差分动作组缺失时回落基础动作（游戏 checkActionExist 同语义）；
      // id 恒取词条原始动作名保持唯一（回落只影响实际播放——id 用 playable 时
      // Ex 与基础词条同 id，高亮判据 item.id === active 会双双命中）
      const playable =
        e.ex && e.fallback && !triggers.value.includes(e.action)
          ? e.fallback
          : e.action
      return { id: e.action, play: playable, raw: e.action, label: e.label, diff: e.diff }
    })
  }
  const rank = (id) => {
    const i = TRIGGER_ORDER.indexOf(id)
    return i === -1 ? TRIGGER_ORDER.length : i
  }
  return triggers.value
    .filter((id) => !AMBIENT_GROUPS.has(id))
    .map((id) => ({ id, raw: id, label: TRIGGER_LABELS[id] ?? id, diff: false }))
    .sort((a, b) => rank(a.id) - rank(b.id)) // Array.sort 稳定，同级保持声明顺序
})

function playTrigger(item) {
  activeTrigger.value = item.id
  stageRef.value?.play(item.play ?? item.id)
}
</script>

<template>
  <div class="layout">
    <!-- 舞台永远占满容器，两侧栏作为蒙板浮在上面。key 用基底 id：形态切换只换 url 走原地重挂，不重建舞台 -->
    <Stage v-if="activeModel" ref="stageRef" class="stage" :key="activeId" :model-url="activeModel.url"
      @motions="onStageMotions" />
    <!-- 空态提示：本地一个皮肤都没有（models/ 空或烘焙失败），指路左侧皮肤列表拉取 -->
    <div v-if="!activeModel" class="empty-hint">
      <h2>{{ isMobile && manifestLoading && !tabs.length ? '正在读取皮肤目录…' : '还没有任何皮肤' }}</h2>
      <button v-if="!(isMobile && manifestLoading && !tabs.length)" type="button" @click="skinListOpen = true">打开皮肤列表</button>
    </div>
    <FormToggle v-if="isMulti && activeModel" :side="formSide" :sides="sideSegments" :dynamic="dynamicOn"
      :switching="switching" @side="setSide" @dynamic="setDynamic" />
    <SkinTab v-model:open="skinListOpen" v-model="activeId" :tabs="tabs" title="皮肤列表" :compact="isMobile"
      :catalog-missing="!isMobile && CATALOG.missing" @pull-request="onPullRequest" @generate="catalogDialog = true" />
    <StateTab :items="triggerItems" :active="activeTrigger" title="状态触发" :compact="isMobile" @select="playTrigger" />
    <PullDialog :target="pullTarget" :catalog="catalogDialog" :mobile="isMobile"
      :mobile-progress="extractProgress" :mobile-error="mobileError" @close="closePullDialog" @baked="onBaked"
      @catalog-generated="onCatalogGenerated" @retry="onMobileRetry" />
    <CacheDialog v-if="isMobile" />
    <!-- 目录重排阻断蒙版（游戏更新后的启动对账，mobile/catalog.js）：重排期间禁止
         操作，保证目录重灌发生在无交互窗口；失败态给出「仍要继续」出口 -->
    <div v-if="catalogStatus.active" class="catalog-mask">
      <div class="catalog-card">
        <div v-if="!catalogStatus.failed" class="catalog-spinner"></div>
        <p class="catalog-msg">{{ catalogStatus.msg }}</p>
        <button v-if="catalogStatus.failed" class="catalog-btn" @click="catalogStatus.active = false">
          仍要继续
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.layout {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  /* 全面屏安全区：横屏避开刘海/挖孔与手势条（viewport-fit=cover 才有非零 env 值，
     非全面屏恒为 0 无副作用），挖孔区露出 body 底色 */
  padding: env(safe-area-inset-top) env(safe-area-inset-right)
    env(safe-area-inset-bottom) env(safe-area-inset-left);
}

.stage {
  width: 100%;
  height: 100%;
}

/* 目录重排阻断蒙版：盖住全部侧栏与舞台吃掉所有指针事件，卡片居中提示进展 */
.catalog-mask {
  position: absolute;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(8, 10, 14, 0.72);
}

.catalog-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  max-width: 78%;
  padding: 22px 30px;
  border-radius: 14px;
  background: rgba(20, 24, 32, 0.94);
  color: #dfe5ee;
  text-align: center;
}

.catalog-msg {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
}

.catalog-spinner {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 3px solid rgba(223, 229, 238, 0.25);
  border-top-color: #dfe5ee;
  animation: catalog-spin 0.9s linear infinite;
}

@keyframes catalog-spin {
  to {
    transform: rotate(360deg);
  }
}

.catalog-btn {
  padding: 8px 22px;
  border: 1px solid rgba(223, 229, 238, 0.4);
  border-radius: 999px;
  background: transparent;
  color: #dfe5ee;
  font-size: 13px;
}

/* 空态提示：居中卡片，样式对齐侧栏蒙板主题；压在侧栏 z-index 之下不挡开合 */
.empty-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 5;
  display: grid;
  justify-items: center;
  gap: 10px;
  max-width: 420px;
  padding: 36px 44px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 16px;
  background: rgba(16, 16, 20, 0.72);
  backdrop-filter: blur(12px);
  color: #8a8a93;
  text-align: center;
}

.empty-hint h2 {
  margin: 4px 0 0;
  color: #e8e8ee;
  font: 600 18px/1.4 system-ui, sans-serif;
}

.empty-hint button {
  margin-top: 8px;
  padding: 9px 22px;
  border: 1px solid #4fc08d;
  border-radius: 10px;
  background: #4fc08d;
  color: #0e2016;
  font: 600 14px/1.4 system-ui, sans-serif;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}

.empty-hint button:hover {
  border-color: #66d4a5;
  background: #66d4a5;
}
</style>
