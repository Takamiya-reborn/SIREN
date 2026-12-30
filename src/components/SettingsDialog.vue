<script setup>
import { X } from 'lucide-vue-next'

/** 舞台设置面板：右下角「设置」按钮打开的居中模态。设置项逐行排布（行 = 名称 + 说明 + 控件），
 * 浮层主题对齐 PullDialog；后续新增设置项加行即可 */
defineProps({
  /** 开发者模式（Stage 持久化开关）：控制工具栏 dev 按钮与调试/注入面板的显隐 */
  devMode: { type: Boolean, default: false },
  /** 交互框关闭（Stage 持久化开关）：开 = 显示交互点时不画判定框，点与标签保留 */
  hideZones: { type: Boolean, default: false },
})
defineEmits(['toggle-devmode', 'toggle-hidezones', 'close'])
</script>

<template>
  <div class="settings-overlay" @click.self="$emit('close')">
    <div class="settings-dialog">
      <button class="close" type="button" title="关闭" @click="$emit('close')">
        <X :size="16" />
      </button>
      <h3 class="title">设置</h3>
      <div class="item">
        <div class="item-text">
          <p class="item-name">隐藏交互点的交互框</p>
        </div>
        <button class="switch" type="button" :class="{ on: hideZones }" @click="$emit('toggle-hidezones')">
          <span class="knob" />
        </button>
      </div>
      <div class="item">
        <div class="item-text">
          <p class="item-name">开发者模式</p>
        </div>
        <button class="switch" type="button" :class="{ on: devMode }" @click="$emit('toggle-devmode')">
          <span class="knob" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-overlay {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
}

.settings-dialog {
  position: relative;
  width: 420px;
  padding: 20px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: rgba(16, 16, 20, 0.92);
  backdrop-filter: blur(12px);
  color: #e8e8ee;
}

.close {
  position: absolute;
  top: 10px;
  right: 10px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: #8a8a93;
  cursor: pointer;
}

.close:hover {
  color: #e8e8ee;
}

.title {
  margin: 0 0 14px;
  font: 600 15px/1.4 system-ui, sans-serif;
}

/* 设置项行：名称/说明占左，控件贴右；后续设置项沿用此行结构 */
.item {
  display: flex;
  align-items: center;
  gap: 12px;
}

.item + .item {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.item-text {
  flex: 1;
  min-width: 0;
}

.item-name {
  margin: 0;
  font: 500 13px/1.4 system-ui, sans-serif;
}

/* 滑动开关：off 灰轨 / on 主题绿轨，圆钮滑动过渡 */
.switch {
  flex: none;
  width: 36px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  cursor: pointer;
  transition: background 0.15s;
}

.switch .knob {
  display: block;
  width: 14px;
  height: 14px;
  margin: 3px;
  border-radius: 50%;
  background: #c8c8d0;
  transition: transform 0.15s, background 0.15s;
}

.switch.on {
  background: #4fc08d;
}

.switch.on .knob {
  transform: translateX(16px);
  background: #10221a;
}
</style>
