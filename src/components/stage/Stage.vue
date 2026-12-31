<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createCamera } from '../../stage/camera'
import { createActions } from '../../l2d/motion/actions'
import { createGestures } from '../../stage/gestures'
import { mountModel } from '../../stage/mount.js'
import HudPanel from '../hud/HudPanel.vue'
import SettingsDialog from '../SettingsDialog.vue'
import { createStageContext } from './stageContext.js'
import { createStageLifecycle } from './stageLifecycle.js'
import { usePersistedFlag } from './usePersistedFlag.js'
import { getQuality, setQuality } from '../../stage/stageQuality.js'
import { getQualityPreset } from '../../stage/renderQuality.js'
import { thumbWarm } from '../../platform/thumbWarm.js'

const props = defineProps({
  modelUrl: { type: String, required: true },
  /** 内容适配系数：1 = 撑满较短轴，<1 留边，>1 允许少量裁切 */
  fill: { type: Number, default: 1 },
})

const emit = defineEmits(['motions'])

const canvasHost = ref(null)
const status = ref('正在初始化舞台…')
const currentMotion = ref('')
// 交互点提示（interaction/ 的 hints 覆盖层）开关
const showHints = ref(true)
// 交互框关闭子开关（设置面板持久化）：开 = 交互点照显但不画网格判定框，点与标签保留
const hideZones = usePersistedFlag('l2d.hideZones', true)
// 触点涟漪（游戏"触点特效"的复刻，stage/clickEffect.js）开关；
// 与游戏 SHOW_TOUCH_EFFECT 同语义（默认开），localStorage 持久化
const showRipple = usePersistedFlag('l2d.showClickRipple', true)
// 誓约戒指（游戏 ship.propose 的外置开关，l2d/fx/ring.js 逐帧写 Paramring）开关，localStorage 持久化
const showRing = usePersistedFlag('l2d.showOathRing', false)
// 侧栏缩略图预热开关（SettingsDialog 控制；触发与持久化链见 platform/thumbWarm.js，模块级自走）
// 调试信息（状态机 拖拽参数机 HUD 读数）独立于交互点开关；hud 为结构化数据；默认关闭，调试时再开
const showDebug = ref(false)
// 注入面板独立于调试信息开关；默认关闭
const showInject = ref(false)
const hud = ref(null)
// 渲染画质档位（stageQuality.js 四档：标准/高清/超清/极致）：ref 与模块级档位互为镜像（挂载链读模块），
// watch 落 setQuality 持久化；切档原地刷新走 lifecycle.applyQuality
const renderQuality = ref(getQuality())
watch(renderQuality, (q) => setQuality(q))
// 开发者模式：显示工具栏 dev 按钮（调试信息/注入）与调试/注入面板；纯会话态不进
// localStorage（每次启动恒为关，开发者每次会话现开——持久化会把误开的调试界面钉进
// 日常会话）；非开发者界面只有常用开关；交互点供测试者使用，不随之隐藏
const devMode = ref(false)
// 设置面板（居中模态）开合
const settingsOpen = ref(false)
// HUD 的 FPS 读数（0.5s 窗口帧计数，避免逐帧触发响应式重渲）
const fps = ref(0)
// 形态切换黑幕（App 对缺换出动画方向的黑屏补偿）：ctx._curtain 由挂载总入口消费
const curtainOn = ref(false)

/** 舞台上下文：各 l2d/ 模块共享的可变状态（契约注释见 stageContext.js） */
const ctx = createStageContext({
  status,
  currentMotion,
  hud,
  fill: () => props.fill,
  emit,
})

// 动作库补丁不在此安装：它静态依赖 L2D 库，安装挪进挂载路径（stageLifecycle.mount），
// 保持 L2D 库整体在异步 chunk（目录页首包不含它）
// 黑幕桥：挂载链经 ctx 撤幕，App 经 stage.curtain 置幕
ctx._curtain = (on) => (curtainOn.value = on)
// 取景适配与动作播放 API
ctx.camera = createCamera(ctx)
const actions = createActions(ctx)
ctx.actions = actions
const gestures = createGestures(ctx)

// 舞台生命周期（pixi app/指针监听/ticker 装配/销毁），画质 watch 在此之后接线
const lifecycle = createStageLifecycle({
  ctx,
  canvasHost,
  gestures,
  showHints,
  hideZones,
  showRipple,
  showRing,
  renderQuality,
  fps,
  devMode,
  showDebug,
  showInject,
  modelUrl: () => props.modelUrl,
})
// 切档：默认原地刷新（applyQuality）；移动端特化——跨越 ASTC 直通 ↔ GPU 解码边界时
// 纹理上传路径不同，须干净重建舞台（桌面无 ASTC 分层，永不走 remount 分支）
const qualitySwitching = ref(false)
watch(renderQuality, async (next, prev) => {
  const isMobile = typeof props.modelUrl === 'string' && props.modelUrl.startsWith('siren://')
  const prevDecode = getQualityPreset(prev).astcDecodeToRgba
  const nextDecode = getQualityPreset(next).astcDecodeToRgba
  if (isMobile && prevDecode !== nextDecode) {
    if (qualitySwitching.value) return
    console.info(`[quality] ${prev}→${next}（remount）`)
    status.value = '正在切换画质…'
    qualitySwitching.value = true
    try {
      await lifecycle.remount()
    } finally {
      qualitySwitching.value = false
    }
  } else {
    console.info(`[quality] ${prev}→${next}（原地刷新）`)
    lifecycle.applyQuality()
  }
})

onMounted(() => lifecycle.mount())
onBeforeUnmount(() => lifecycle.unmount())

watch(() => props.modelUrl, (url) => url && mountModel(ctx, url))

/** 供外部（状态触发面板）直接播放指定动作组；spine 侧走 _spineTrigger 分派
 * （变体名重挂切换、动画名就地单发播完回落 starting 循环）。
 * playAndWait 等过渡动画播完再续（形态切换）：spine 侧走 _spineTransition（change_out 单发），
 * L2D 侧走 actions.playTransition；两侧组名缺失都返回 false（调用方退化直切）。
 * setEntryGroup 登记换入组（change_in/login）：下一次挂载消费，揭幕瞬间起播换入动画。 */
defineExpose({
  // 纯静态立绘无可播动作（internalModel 缺失且非 spine 链）：词条点击走 _imagePlay
  // 换脸（游戏档案页 UpdatePaintingFace 同语义），未装表情层时 no-op；
  // 解锁视频（_videoPlay，游戏 PlayCpkMovie 同语义）优先于各皮肤链分派
  play: (group) => {
    if (ctx._videoPlay?.(group)) return
    return ctx._imagePlay
      ? ctx._imagePlay(group)
      : ctx._spineTrigger
        ? ctx._spineTrigger(group)
        : ctx.model?.internalModel
          ? ctx.actions.playMotion(group)
          : undefined
  },
  playAndWait: (group) =>
    ctx.model?.state && ctx._spineTransition
      ? ctx._spineTransition(group)
      : ctx.actions.playTransition(group),
  /** 换装转场覆盖层（change_skin.action）：changeskin/<action> 烘焙产物全屏播放，
   * 返回 {swap, finished, destroy}；未烘焙返回 null，调用方退化直切链。
   * 动态 import 与 spineMount 同策略：pixi-spine 不进舞台主包 */
  playChangeSkin: (action, index) =>
    import('../../spine/changeskin.js').then((m) => m.playChangeOverlay(ctx, action, index)),
  /** 预热转场覆盖层（后台加载进缓存，不播） */
  warmChangeSkin: (action) =>
    import('../../spine/changeskin.js').then((m) => m.warmChangeOverlay(action)),
  /** 换入动画（finish 事件时机由 App 编排）：游戏两级 fallback——change_in 存在放
   * change_in，缺失回落 login（mainlive2dpainting/mainspinepainting 同语义） */
  playChangeIn: (group) => {
    const model = ctx.model
    if (!model) return
    if (model.state && ctx._spineTrigger) {
      const has = !!model.spineData.findAnimation(group)
      ctx._spineTrigger(has ? group : 'login')
    } else {
      const has = !!(model.internalModel?.settings?.motions?.[group]?.length)
      ctx.actions.playMotion(has ? group : 'login')
    }
  },
  setEntryGroup: (group) => {
    ctx._entryGroup = group ?? null
  },
  /** 形态切换并行加载的揭幕闸门（消费方见 mount/l2dMount.js 与 mount/spineMount.js）：
   * 置位后挂载链装配完成不立即揭幕（也不叠加载文字），等 releaseReveal 放行再收旧换新并起播换入组。
   * App 侧编排在换出动画起播前置位、播完放行，换出与目标形态加载全程并行 */
  holdReveal: () => {
    ctx._revealHold = true
  },
  releaseReveal: () => {
    ctx._revealHold = false
  },
  /** 形态切换黑幕（缺换出动画方向的黑屏补偿）：置幕后挂载链收旧换新在黑幕后进行，
   * 挂载总入口在收场时撤幕（stage/mount.js settle）。返回 void，节奏由调用方控制 */
  curtain: (on) => (curtainOn.value = on),
})
</script>

<template>
  <div class="stage">
    <div ref="canvasHost" class="canvas-host" />
    <!-- 形态切换黑幕：缺换出动画方向的换挂遮罩（黑屏再亮起），见 curtain expose -->
    <div class="curtain" :class="{ on: curtainOn }" />
    <HudPanel :hud="hud" :show-hints="showHints" :show-debug="showDebug" :show-inject="showInject"
      :dev-mode="devMode" :fps="fps"
      @toggle-hints="showHints = !showHints" @toggle-debug="showDebug = !showDebug"
      @toggle-inject="showInject = !showInject"
      @toggle-devmode="devMode = !devMode" @open-settings="settingsOpen = true"
      @reset="actions.resetInteraction()" />
    <SettingsDialog v-if="settingsOpen" :dev-mode="devMode" :hide-zones="hideZones" :show-ripple="showRipple"
      :show-ring="showRing" :thumb-warm="thumbWarm" :render-quality="renderQuality" @toggle-devmode="devMode = !devMode"
      @toggle-hidezones="hideZones = !hideZones" @toggle-showripple="showRipple = !showRipple"
      @toggle-showring="showRing = !showRing" @toggle-thumbwarm="thumbWarm = !thumbWarm"
      @select-quality="renderQuality = $event" @close="settingsOpen = false" />
    <p v-if="status" class="status">{{ status }}</p>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  width: 100%;
  height: 100%;
}

.canvas-host {
  width: 100%;
  height: 100%;
}

/* 形态切换黑幕：盖住 canvas 层，黑入 0.25s；pointer-events 关闭避免拦截手势 */
.curtain {
  position: absolute;
  inset: 0;
  background: #000;
  opacity: 0;
  transition: opacity 0.25s ease-out;
  pointer-events: none;
  z-index: 3;
}

.curtain.on {
  opacity: 1;
}

.canvas-host :deep(canvas) {
  display: block;
  touch-action: none;
  /* 按住拖拽属于交互语义，屏蔽浏览器默认手势 */
}

.status {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: #8a8a93;
  font: 14px/1.6 system-ui, sans-serif;
  user-select: none;
}
</style>
