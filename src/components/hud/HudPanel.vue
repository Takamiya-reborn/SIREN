<script setup>
/** 调试/注入面板壳：工具栏（Toolbar.vue）+ 注入面板（ViewGroup+InjectGroup）+ 调试面板
 * （PlaybackGroup/StateGroup/MachineGroup/MinigameGroup/CalibrationGroup）。分组折叠结构在
 * GroupSection.vue，共享样式在 panel.css（非 scoped 引入一次）。顶层 props/emits 面与原
 * 单文件版一致（Stage 的接线零改动）。 */
import Toolbar from './Toolbar.vue'
import ViewGroup from './groups/ViewGroup.vue'
import InjectGroup from './groups/InjectGroup.vue'
import PlaybackGroup from './groups/PlaybackGroup.vue'
import StateGroup from './groups/StateGroup.vue'
import MachineGroup from './groups/MachineGroup.vue'
import MinigameGroup from './groups/MinigameGroup.vue'
import CalibrationGroup from './groups/CalibrationGroup.vue'

defineProps({
  /** 结构化 HUD 读数（l2d/hud 组装）：状态参数、非默认残留、机器读数、标定 */
  hud: { type: Object, default: null },
  showHints: { type: Boolean, default: true },
  showDebug: { type: Boolean, default: false },
  /** 注入面板（参数覆盖层）独立开关：不随调试信息面板收起 */
  showInject: { type: Boolean, default: false },
  /** 开发者模式：显示工具栏 dev 按钮与调试/注入面板（默认关，非开发者界面只有常用开关） */
  devMode: { type: Boolean, default: false },
  /** FPS 读数（Stage 每 0.5s 采样 app.ticker.FPS） */
  fps: { type: Number, default: 0 },
})

const emit = defineEmits(['toggle-hints', 'toggle-debug', 'toggle-inject', 'toggle-devmode', 'open-settings', 'reset'])
</script>

<template>
  <Toolbar :show-hints="showHints" :show-debug="showDebug" :show-inject="showInject"
    :dev-mode="devMode" @toggle-hints="emit('toggle-hints')"
    @toggle-debug="emit('toggle-debug')" @toggle-inject="emit('toggle-inject')"
    @toggle-devmode="emit('toggle-devmode')"
    @open-settings="emit('open-settings')" @reset="emit('reset')" />

  <div v-if="devMode && (showDebug || showInject) && hud" class="debug-stack">
    <!-- 注入面板：独立开关，调试面板收起时仍可用。取景三轴对 spine 皮肤也可用
         （spine 无参数层，hud.override 为 null，面板外壳不按它 gating） -->
    <div v-if="showInject" class="debug-panel">
      <ViewGroup :hud="hud" />
      <InjectGroup :hud="hud" />
    </div>
    <div v-if="showDebug" class="debug-panel">
      <!-- 首行常显：FPS 实时读数（0.5s 窗口计数）与帧耗时剖析（stage/frameStats.js，
           各子系统每帧 CPU 毫秒 EMA），不随分组折叠 -->
      <span class="debug-pair">{{ fps }} FPS</span>
      <span v-if="hud.frame" class="debug-pair" title="每帧 CPU 毫秒（EMA）：
模型 = L2D 动作求值+物理 / spine 骨骼求值
内核 = L2D 网格重建+GL 提交
渲染 = pixi 整帧渲染（含模型+内核）
参数机 / 提示层 / HUD = 舞台 ticker 三段">
        模{{ hud.frame.modelMs.toFixed(1) }} 内{{ hud.frame.drawMs.toFixed(1) }}
        渲{{ hud.frame.renderMs.toFixed(1) }} 机{{ hud.frame.orchMs.toFixed(1) }}
        示{{ hud.frame.hintsMs.toFixed(1) }} 板{{ hud.frame.hudMs.toFixed(1) }}ms
      </span>
      <PlaybackGroup :hud="hud" />
      <StateGroup :hud="hud" />
      <template v-if="hud.machine">
        <MachineGroup :machine="hud.machine" :rings="hud.rings" />
        <MinigameGroup :machine="hud.machine" />
      </template>
      <CalibrationGroup :hud="hud" />
    </div>
  </div>
</template>

<style src="./panel.css"></style>
