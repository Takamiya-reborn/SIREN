<script setup>
import { computed, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { QUALITY_LABELS, QUALITY_ORDER } from '../stage/stageQuality.js'

/** 舞台设置面板：右下角「设置」按钮打开的居中模态。设置项逐行排布（行 = 名称 + 说明 + 控件），
 * 浮层主题对齐 PullDialog；后续新增设置项加行即可 */
const props = defineProps({
  /** 开发者模式（Stage 持久化开关）：控制工具栏 dev 按钮与调试/注入面板的显隐 */
  devMode: { type: Boolean, default: false },
  /** 交互框关闭（Stage 持久化开关）：开 = 显示交互点时不画判定框，点与标签保留 */
  hideZones: { type: Boolean, default: false },
  /** 渲染画质档位（stageQuality.js 四档 key）：滑条吸附切换，切档由 Stage 原地刷新 */
  renderQuality: { type: String, default: 'high' },
  /** 触点涟漪（游戏"触点特效"复刻）开关，Stage 持久化 */
  showRipple: { type: Boolean, default: true },
  /** 誓约戒指（游戏 ship.propose 的外置显示开关，ring.js 逐帧写 Paramring）开关，Stage 持久化 */
  showRing: { type: Boolean, default: false },
  /** 侧栏缩略图预热开关（Stage 持久化，高配机默认开）：dev server 后台把全量目录
   * dock 卡拉取解码落 .tmp/thumbs 磁盘缓存，换侧栏滚动零按需生产 */
  thumbWarm: { type: Boolean, default: false },
})
const emit = defineEmits(['toggle-devmode', 'toggle-hidezones', 'toggle-showripple', 'toggle-showring', 'toggle-thumbwarm', 'select-quality', 'close'])

const qualityIndex = computed(() => Math.max(0, QUALITY_ORDER.indexOf(props.renderQuality)))
// 拖动只更新本地预览（标尺高亮+滑块位置），change（松手/键盘步进）才提交切档——
// 连续 input 逐格落档会让缓冲重建连环触发，拖动手感抖动
const hoverIndex = ref(qualityIndex.value)
watch(qualityIndex, (i) => (hoverIndex.value = i))
function onCommit(e) {
  emit('select-quality', QUALITY_ORDER[+e.target.value])
}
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
          <p class="item-name">整体画质</p>
        </div>
        <div class="quality-ctl">
          <input class="quality-range" type="range" min="0" max="3" step="1" :value="hoverIndex"
            @input="hoverIndex = +$event.target.value" @change="onCommit">
          <div class="quality-scale">
            <span v-for="(q, i) in QUALITY_ORDER" :key="q" class="quality-tick"
              :class="{ sel: hoverIndex === i }" @click="$emit('select-quality', q)">{{ QUALITY_LABELS[q] }}</span>
          </div>
        </div>
      </div>
      <div class="item">
        <div class="item-text">
          <p class="item-name">触点涟漪</p>
        </div>
        <button class="switch" type="button" :class="{ on: showRipple }" @click="$emit('toggle-showripple')">
          <span class="knob" />
        </button>
      </div>
      <div class="item">
        <div class="item-text">
          <p class="item-name">誓约戒指显示</p>
        </div>
        <button class="switch" type="button" :class="{ on: showRing }" @click="$emit('toggle-showring')">
          <span class="knob" />
        </button>
      </div>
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
          <p class="item-name">侧栏缩略图预热</p>
          <p class="item-desc">后台预产全目录 dock 卡到磁盘缓存（占数百 MB），换侧栏滚动与刷新零等待；需 adb 设备在线</p>
        </div>
        <button class="switch" type="button" :class="{ on: thumbWarm }" @click="$emit('toggle-thumbwarm')">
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

/* 设置项说明小字（可选，跟随名称下方弱化灰阶） */
.item-desc {
  margin: 2px 0 0;
  color: #6a6a73;
  font: 400 11.5px/1.4 system-ui, sans-serif;
}

/* 画质滑条：右列竖排（滑条 + 四档标尺），吸附位由标尺刻度对齐 */
.quality-ctl {
  flex: none;
  width: 176px;
}

.quality-range {
  width: 100%;
  margin: 0;
  accent-color: #4fc08d;
}

.quality-scale {
  position: relative;
  height: 18px;
  margin-top: 2px;
}

/* 四档标签均布在滑条轨道上（首末内缩滑块半径对准吸附位），当前档高亮绿 */
.quality-tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  font: 500 11px/1.4 system-ui, sans-serif;
  color: #8a8a93;
  white-space: nowrap;
  cursor: pointer;
}

.quality-tick:nth-child(1) { left: 8px; }
.quality-tick:nth-child(2) { left: calc(8px + (100% - 16px) / 3); }
.quality-tick:nth-child(3) { left: calc(8px + (100% - 16px) * 2 / 3); }
.quality-tick:nth-child(4) { left: calc(100% - 8px); }

.quality-tick.sel {
  color: #4fc08d;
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
