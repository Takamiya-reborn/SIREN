<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowUp } from 'lucide-vue-next'

/**
 * 自绘滚动条：隐藏原生滚动条（叠加滚动条模式下 ::-webkit-scrollbar 会被浏览器忽略），
 * 按滚动位置画半透明滑块。滑块自动隐藏：滚动或悬停时出现，悬停期间保持常显，
 * 移出即隐；纯滚动唤出时停止后延时淡出，拖拽期间保持。
 * 根节点 flex:1 占满父容器的剩余高度（父容器需为 flex 列布局），
 * 滑轨只覆盖本组件区域——面板里标题/搜索框等固定区不参与滚动与滑轨。
 * 滑轨列独占布局宽度不叠加内容：距右缘 inset px，视口右缘让出 inset+width px
 *（inset 留给面板缘的间隙，消费方需保证骑缘把手内伸不超过 inset）。滑块可拖拽，滑轨空白处点击跳转。
 * topButton：下滑超过 TOP_THRESHOLD 后在右下角悬浮「回到顶部」按钮，点击平滑滚回顶部。
 */
const props = defineProps({
  /** 滑轨（滑块右缘）距容器右缘的距离（px） */
  inset: { type: Number, default: 4 },
  /** 滑块宽度（px） */
  width: { type: Number, default: 14 },
  /** 悬浮「回到顶部」按钮开关 */
  topButton: { type: Boolean, default: false },
})

const emit = defineEmits(['viewport'])

const viewport = ref(null)
const content = ref(null)
const scrollable = ref(false)
const active = ref(false)
const thumbH = ref(0)
const thumbTop = ref(0)
const showTop = ref(false)

const MARGIN = 4 // 滑轨上下留白
const HIDE_DELAY = 900 // 停止滚动后滑块开始淡出的延时（ms）
const TOP_THRESHOLD = 240 // 下滑超过该距离才悬浮 top 按钮（px）
let trackH = 0
let ro = null
let drag = null
let hideTimer = null
let hovering = false

function reveal() {
  active.value = true
  if (hovering) return // 悬停期间保持常显，不排淡出
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => (active.value = false), HIDE_DELAY)
}

function update() {
  const el = viewport.value
  if (!el) return
  // 视口状态上报（窗口化列表消费方按 scrollTop 算可见切片）：与滑轨更新同一 rAF 节拍，
  // 内容尺寸变化（RO 监听 viewport+content）与滚动都会走到
  emit('viewport', { top: el.scrollTop, height: el.clientHeight })
  const maxScroll = el.scrollHeight - el.clientHeight
  scrollable.value = maxScroll > 0
  if (!scrollable.value) {
    active.value = false
    showTop.value = false
    return
  }
  showTop.value = props.topButton && el.scrollTop > TOP_THRESHOLD
  reveal()
  trackH = el.clientHeight - MARGIN * 2
  // 全量目录数千条、可滚距离数万 px，按内容比例滑块只剩几 px——钳到可抓握的最小长度
  //（滑块比真实比例偏胖是通用做法，top 映射仍按 scrollTop 线性，定位不受影响）
  thumbH.value = Math.max(56, Math.round((trackH * el.clientHeight) / el.scrollHeight))
  thumbTop.value = MARGIN + (el.scrollTop / maxScroll) * (trackH - thumbH.value)
}

// 滚动事件逐帧合并：一次 rAF 只量一次尺寸、写一次响应式（scroll 事件一帧可多次，
// 每次都读 scrollHeight 强制布局 + 触发 Vue 重渲）
let raf = 0
function scheduleUpdate() {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    update()
  })
}

function scrollTop() {
  viewport.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

function onThumbDown(e) {
  drag = { y: e.clientY, top: viewport.value.scrollTop }
  active.value = true
  clearTimeout(hideTimer) // 拖拽期间不淡出
  e.currentTarget.setPointerCapture(e.pointerId)
}

function onThumbMove(e) {
  if (!drag) return
  const el = viewport.value
  const maxScroll = el.scrollHeight - el.clientHeight
  const maxThumb = Math.max(1, trackH - thumbH.value)
  el.scrollTop = drag.top + ((e.clientY - drag.y) * maxScroll) / maxThumb
}

function onThumbUp() {
  drag = null
  reveal()
}

function onEnter() {
  hovering = true
  active.value = true
  clearTimeout(hideTimer)
}

function onLeave() {
  hovering = false
  if (!drag) {
    clearTimeout(hideTimer)
    active.value = false
  }
}

function onTrackDown(e) {
  if (e.target !== e.currentTarget) return // 只响应滑轨空白处，滑块点击交给拖拽
  const el = viewport.value
  const rect = e.currentTarget.getBoundingClientRect()
  const ratio = (e.clientY - rect.top - thumbH.value / 2) / Math.max(1, trackH - thumbH.value)
  el.scrollTop = ratio * (el.scrollHeight - el.clientHeight)
}

onMounted(() => {
  update()
  ro = new ResizeObserver(scheduleUpdate)
  ro.observe(viewport.value)
  ro.observe(content.value)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  clearTimeout(hideTimer)
  if (raf) cancelAnimationFrame(raf)
})
</script>

<template>
  <div class="custom-scroll" @pointerenter="onEnter" @pointerleave="onLeave">
    <!-- 视口右缘让出滑轨列（inset + width）：滑轨占真实布局宽度，不再叠加在内容上 -->
    <div ref="viewport" class="viewport" :style="{ right: inset + width + 'px' }" @scroll="scheduleUpdate">
      <div ref="content" class="content">
        <slot />
      </div>
    </div>
    <div v-show="scrollable" class="track" :class="{ active }" :style="{ right: inset + 'px', width: width + 'px' }"
      @pointerdown="onTrackDown">
      <div class="thumb" :style="{ top: thumbTop + 'px', height: thumbH + 'px', width: width + 'px' }"
        @pointerdown="onThumbDown" @pointermove="onThumbMove" @pointerup="onThumbUp" @pointercancel="onThumbUp" />
    </div>
    <button v-show="showTop" class="top-btn" type="button" title="回到顶部" @click="scrollTop">
      <ArrowUp :size="22" />
    </button>
  </div>
</template>

<style scoped>
.custom-scroll {
  position: relative;
  overflow: hidden;
  flex: 1;
  min-height: 0;
}

/* 原生滚动条双向隐藏：Firefox 走 scrollbar-width，Chromium 走 webkit 伪元素 */
.viewport {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  scrollbar-width: none;
}

.viewport::-webkit-scrollbar {
  display: none;
}

.track {
  position: absolute;
  top: 0;
  bottom: 0;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.25s;
  /* 深色底轨：列表叠在彩色缩略图上，无底轨的裸滑块会被亮图吃掉 */
  border-radius: 999px;
  background: rgba(16, 16, 20, 0.55);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}

.track.active {
  opacity: 1;
  pointer-events: auto;
}

.thumb {
  position: absolute;
  left: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 0 2px rgba(16, 16, 20, 0.6);
  touch-action: none;
  transition: background 0.15s;
}

.thumb:hover {
  background: #fff;
}

.thumb:active {
  background: #fff;
}

/* 悬浮 top 按钮：右下角悬浮在滑轨列外侧（滑轨列占 inset..inset+width，SkinTab 为 8..28px），
   左移 6px 缝隙不盖滑轨与滑块 */
.top-btn {
  position: absolute;
  right: 34px;
  bottom: 16px;
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: #4fc08d;
  color: #fff;
  cursor: pointer;
  transition: filter 0.15s;
}

.top-btn:hover {
  filter: brightness(1.12);
}
</style>
