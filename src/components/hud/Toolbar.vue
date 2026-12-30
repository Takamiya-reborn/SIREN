<script setup>
import { ref } from 'vue'
import { Capacitor } from '@capacitor/core'
import { QUALITY_LABELS, QUALITY_ORDER } from '../../stage/renderQuality.js'
import { openCacheManager } from '../../mobile/cacheManager.js'

const isMobile = Capacitor.isNativePlatform()

/** 舞台右下角工具排（开关转发给 Stage 的 refs；画质/交互点/誓约戒指是用户功能，不随 dev 隐藏收起） */
const props = defineProps({
  showZones: { type: Boolean, default: true },
  showHints: { type: Boolean, default: true },
  showDebug: { type: Boolean, default: false },
  showInject: { type: Boolean, default: false },
  showRipple: { type: Boolean, default: true },
  showRing: { type: Boolean, default: false },
  lockFrame: { type: Boolean, default: false },
  renderQuality: { type: String, default: 'low' },
  hideDev: { type: Boolean, default: false },
})
const emit = defineEmits(['toggle-hints', 'toggle-zones', 'toggle-debug', 'toggle-inject', 'toggle-ripple', 'toggle-ring', 'toggle-lockframe', 'select-quality', 'toggle-hidedev', 'reset'])

// 画质滑条：点按钮弹出注入同款滑条行（min0/max2/step1 吸附三档）。
// 确认不依赖松手事件（WebView 对 range 的 change/pointerup 不可靠）：
// 拖动 input 驱动，停 250ms 自动确认（等效松手即确认）；change 到达时立即冲正
const qualityOpen = ref(false)
const qualityHover = ref(0)
let commitTimer = null

const qualityIndex = () => Math.max(0, QUALITY_ORDER.indexOf(props.renderQuality))

function toggleQuality() {
  qualityOpen.value = !qualityOpen.value
  if (qualityOpen.value) qualityHover.value = qualityIndex()
}

function commitQuality() {
  clearTimeout(commitTimer)
  commitTimer = null
  const picked = QUALITY_ORDER[qualityHover.value]
  if (picked === props.renderQuality) return
  console.info(`[quality] picker commit ${picked}`)
  emit('select-quality', picked)
}

function onQualityInput(e) {
  qualityHover.value = +e.target.value
  clearTimeout(commitTimer)
  commitTimer = setTimeout(commitQuality, 250)
}
</script>

<template>
  <div class="stage-toolbar">
    <button v-if="!hideDev" class="hint-toggle" type="button" :class="{ on: showDebug }" @click="$emit('toggle-debug')">
      调试信息
    </button>
    <button v-if="!hideDev" class="hint-toggle" type="button" :class="{ on: showInject }" @click="$emit('toggle-inject')">
      注入
    </button>
    <button v-if="!hideDev" class="hint-toggle" type="button" :class="{ on: showRipple }" @click="$emit('toggle-ripple')">
      触点涟漪
    </button>
    <button v-if="!hideDev" class="hint-toggle" type="button" :class="{ on: lockFrame }" @click="$emit('toggle-lockframe')">
      锁帧 60
    </button>
    <button class="hint-toggle" type="button" @click="$emit('toggle-hidedev')">
      {{ hideDev ? '显示dev功能' : '隐藏dev功能' }}
    </button>
    <button v-if="isMobile" class="hint-toggle" type="button" @click="openCacheManager()">
      缓存
    </button>
    <div class="quality-wrap">
      <div v-if="qualityOpen" class="quality-slider debug-panel">
        <div class="inject-item">
          <span class="debug-pair">质量</span>
          <div class="quality-range">
            <div class="quality-scale">
              <span v-for="(q, i) in QUALITY_ORDER" :key="q" class="quality-tick" :class="{ sel: qualityHover === i }">
                <em>{{ QUALITY_LABELS[q] }}</em><i />
              </span>
            </div>
            <input class="inject-range" type="range" min="0" max="2" step="1"
              :value="qualityHover" @input="onQualityInput" @change="commitQuality()">
          </div>
        </div>
      </div>
      <button class="hint-toggle" type="button" :class="{ on: qualityOpen }"
        title="渲染画质：流畅（压缩直通省内存） / 高清（平滑抗锯齿） / 超清（超采样抗锯齿）" @click="toggleQuality">
        画质 {{ QUALITY_LABELS[renderQuality] ?? '流畅' }}
      </button>
    </div>
    <button class="hint-toggle" type="button" :class="{ on: showRing }" @click="$emit('toggle-ring')">
      誓约戒指
    </button>
    <button class="hint-toggle" type="button" :class="{ on: showHints }" @click="$emit('toggle-hints')">
      交互点
    </button>
    <button class="hint-toggle" type="button" :class="{ on: showZones }" @click="$emit('toggle-zones')">
      范围框
    </button>
    <button class="hint-toggle" type="button" @click="$emit('reset')">
      重置交互
    </button>
  </div>
</template>
