<script setup>
/** 舞台右下角工具排：常用开关平铺（交互点/誓约戒指是测试者功能，不随开发者模式收起）；
 * dev 开关仅开发者模式开启时出现在排内，齿轮按钮打开 Stage 的设置面板（开关转发给 Stage 的 refs） */
import { Settings } from 'lucide-vue-next'

defineProps({
  showHints: { type: Boolean, default: true },
  showDebug: { type: Boolean, default: false },
  showInject: { type: Boolean, default: false },
  showRipple: { type: Boolean, default: true },
  showRing: { type: Boolean, default: false },
  lockFrame: { type: Boolean, default: false },
  devMode: { type: Boolean, default: false },
})
defineEmits(['toggle-hints', 'toggle-debug', 'toggle-inject', 'toggle-ripple', 'toggle-ring', 'toggle-lockframe', 'toggle-devmode', 'open-settings', 'reset'])
</script>

<template>
  <div class="stage-toolbar">
    <div v-if="devMode" class="toolbar-row">
      <button class="hint-toggle" type="button" :class="{ on: showDebug }" @click="$emit('toggle-debug')">
        调试信息
      </button>
      <button class="hint-toggle" type="button" :class="{ on: showInject }" @click="$emit('toggle-inject')">
        注入
      </button>
      <button class="hint-toggle" type="button" :class="{ on: lockFrame }" @click="$emit('toggle-lockframe')">
        锁帧 60
      </button>
    </div>
    <div class="toolbar-row">
      <button class="hint-toggle" type="button" :class="{ on: showRipple }" @click="$emit('toggle-ripple')">
        触点涟漪
      </button>
      <button class="hint-toggle" type="button" :class="{ on: showRing }" @click="$emit('toggle-ring')">
        誓约戒指
      </button>
      <button class="hint-toggle" type="button" :class="{ on: showHints }" @click="$emit('toggle-hints')">
        交互点
      </button>
      <button class="hint-toggle" type="button" @click="$emit('reset')">
        重置交互
      </button>
      <button class="hint-toggle icon" type="button" title="设置" @click="$emit('open-settings')">
        <Settings :size="14" />
      </button>
    </div>
  </div>
</template>
