<script setup>
/**
 * 形态开关：对齐游戏主界面同款控件——形态切换段位（双形态条目才有）+ 动态立绘开关。
 * 动态开：段位按钮在两条动态皮肤间互切（走换装转场链）；动态关：段位按钮在两侧
 * 静态退化立绘间互切（黑幕换挂）。单动态皮肤的静态查看只有开关段。
 */
defineProps({
  /** 当前形态侧 key（'l2d' = 基底侧，'ani' = alt 侧；spine↔spine 双形态基底侧恒记 'l2d'） */
  side: { type: String, required: true },
  /** 形态侧段位清单 [{key, label}]，双形态两段（label 随基底类型 L2D/ANI 或双 ANI） */
  sides: { type: Array, default: () => [] },
  /** 动态立绘开关当前状态 */
  dynamic: { type: Boolean, default: true },
  /** 切换过渡进行中禁点 */
  switching: { type: Boolean, default: false },
})

const emit = defineEmits(['side', 'dynamic'])
</script>

<template>
  <div class="form-toggle" :class="{ switching }">
    <!-- 形态切换段位：双形态条目才渲染，点击切到目标形态侧 -->
    <template v-if="sides.length > 1">
      <button v-for="seg in sides" :key="seg.key" class="seg" :class="{ on: side === seg.key }" type="button"
        role="radio" :aria-checked="side === seg.key" :aria-label="`切换到 ${seg.label} 形态`"
        @click="emit('side', seg.key)">
        {{ seg.label }}
      </button>
      <span class="divider" aria-hidden="true" />
    </template>
    <!-- 动态立绘开关（游戏同款文案）：关=当前形态侧的静态退化立绘 -->
    <button class="dyn" :class="{ on: dynamic }" type="button" role="switch" :aria-checked="dynamic"
      @click="emit('dynamic', !dynamic)">
      <span class="dyn-label">动态立绘</span>
      <span class="track" aria-hidden="true"><span class="knob" /></span>
    </button>
  </div>
</template>

<style scoped>
/* 骑在舞台右上角的胶囊：暗底组合控件，主题对齐 SkinTab chips；层级低于调试面板（z:6），面板展开时被盖住 */
.form-toggle {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 5;
  display: flex;
  align-items: center;
  padding: 3px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: rgba(16, 16, 20, 0.72);
  backdrop-filter: blur(12px);
  user-select: none;
}

.form-toggle.switching {
  pointer-events: none;
  opacity: 0.6;
}

.seg {
  min-width: 56px;
  padding: 6px 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #a8a8b2;
  font: 700 13px/1.4 system-ui, sans-serif;
  letter-spacing: 0.06em;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.seg:hover {
  color: #e8e8ee;
}

/* 选中段：主题色实底 + 深色文字（对齐 SkinTab chip.on） */
.seg.on {
  background: #4fc08d;
  color: #0e2016;
}

/* 段位与开关之间的细分隔线 */
.divider {
  width: 1px;
  height: 18px;
  margin: 0 6px;
  background: rgba(255, 255, 255, 0.14);
}

/* 动态立绘开关：label + 滑块轨道，对齐游戏设置行的布局 */
.dyn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
}

.dyn-label {
  color: #a8a8b2;
  font: 700 13px/1.4 system-ui, sans-serif;
  letter-spacing: 0.06em;
  transition: color 0.15s;
}

.dyn:hover .dyn-label {
  color: #e8e8ee;
}

.dyn.on .dyn-label {
  color: #e8e8ee;
}

/* 滑块：关=灰底左置，开=主题色底右置 */
.track {
  position: relative;
  width: 34px;
  height: 18px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.18);
  transition: background 0.15s;
}

.knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #a8a8b2;
  transition: transform 0.15s, background 0.15s;
}

.dyn.on .track {
  background: #4fc08d;
}

.dyn.on .knob {
  transform: translateX(16px);
  background: #0e2016;
}
</style>
