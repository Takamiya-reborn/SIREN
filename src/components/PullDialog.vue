<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Check, ChevronDown, RefreshCw, X } from 'lucide-vue-next'

/**
 * 拉取确认/进度浮层：点未烘焙条目时弹出，确认后由 dev server 跑
 * "adb 拉取 bundle -> extract.js 烘焙"（bundle 全在盘时服务端跳过拉取直接烘焙），
 * 前端轮询 /api/job 展示进度。完成时 emit('baked', painting) 交由父层刷新清单并加载。
 * catalog 模式为目录生成入口（首次使用）：服务端跑「索引刷新 -> gen_catalog」，
 * 完成时 emit('catalog-generated') 交由父层重拉目录。
 */
const props = defineProps({
  /** 拉取目标 SkinTab 条目 { id, label }；catalog 模式下为 null */
  target: { type: Object, default: null },
  /** 目录生成模式：target 为 null，仅设备选择与进度流程复用 */
  catalog: { type: Boolean, default: false },
  /** 移动端模式：跳过确认/设备选择直接进进度态，进度由父层经 mobileProgress 推送
   * （App 内 Shizuku 本机提取，无 adb 设备可选）；提取期间浮层锁死防乱点 */
  mobile: { type: Boolean, default: false },
  /** 移动端进度（{ percent, label }，percent 为 null 表示不定态）：父层提取回调推送 */
  mobileProgress: { type: Object, default: null },
  /** 移动端错误消息（非 null 转错误态）：父层提取失败时设置 */
  mobileError: { type: String, default: null },
})
const emit = defineEmits(['close', 'baked', 'catalog-generated', 'retry'])

const phase = ref('confirm') // confirm | progress | error
const devices = ref([])
const deviceReady = ref(false)
/** 是否需要设备拉取：bundle 全在盘（服务端判定）时不要求 adb，确认按钮不因无设备禁用 */
const needPull = ref(true)
const selectedSerial = ref(null)
const job = ref(null)
let pollTimer = null

const online = computed(() => devices.value.filter((d) => d.state === 'device'))
/** 自定义设备下拉的开关与浮层锚点（原生 select 的系统弹层深色主题下不可控） */
const deviceMenuOpen = ref(false)
const menuRoot = ref(null)
/** 当前选中设备对象（下拉触发器文案）；serial 失配（设备掉线等）回落提示语 */
const selectedDevice = computed(() => online.value.find((d) => d.serial === selectedSerial.value) ?? null)

function onDocClick(e) {
  if (menuRoot.value && !menuRoot.value.contains(e.target)) deviceMenuOpen.value = false
}

watch(deviceMenuOpen, (open) => {
  if (open) document.addEventListener('click', onDocClick)
  else document.removeEventListener('click', onDocClick)
})

function selectDevice(serial) {
  selectedSerial.value = serial
  deviceMenuOpen.value = false
}
/** 弹层开关：皮肤拉取条目或目录生成模式任一置真 */
const isOpen = computed(() => !!props.target || props.catalog)
/** 标题里的对象名：皮肤条目用条目 label，目录模式固定文案 */
const targetLabel = computed(() => (props.catalog ? '皮肤目录' : props.target?.label ?? ''))
/** 双形态条目（SkinTab 条目带 alt，基底 L2D 或 spine）：一次拉全两套资源，切形态不再二次拉取 */
const isDual = computed(() => !props.catalog && !!props.target?.alt)
const phaseText = computed(() =>
  props.mobile
    ? '正在提取…'
    : job.value?.phase === 'extract'
      ? '正在解包烘焙…'
      : '正在拉取 bundle…',
)
const logTail = computed(() => (job.value?.log ?? []).slice(-5).join('\n'))
/** 展示相位：mobile 模式的错误由父层推送（mobileError），其余走桌面自身状态机 */
const shownPhase = computed(() => (props.mobile && props.mobileError ? 'error' : phase.value))
/** 进度（{ percent, label }，percent 为 null 表示不定态）：mobile 由父层推送，桌面读轮询 job */
const progress = computed(() => (props.mobile ? props.mobileProgress : (job.value?.progress ?? null)))

/** 设备选项文案：型号（代表端口，n 个端口） */
function deviceLabel(d) {
  const ports = d.ports?.length > 1 ? `，${d.ports.length} 个端口` : ''
  return `${d.model || '未知型号'}（${d.serial}${ports}）`
}

async function loadDevices() {
  deviceReady.value = false
  needPull.value = true
  try {
    const url = props.catalog
      ? '/api/device'
      : `/api/device?painting=${encodeURIComponent(props.target.id)}`
    const r = await fetch(url)
    const body = await r.json()
    devices.value = body.devices ?? []
    needPull.value = props.catalog || (body.needPull ?? true)
  } catch {
    devices.value = []
  }
  selectedSerial.value = online.value[0]?.serial ?? null
  deviceMenuOpen.value = false
  deviceReady.value = true
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function pollOnce() {
  try {
    const r = await fetch('/api/job')
    const data = await r.json()
    if (data.status === 'done') {
      stopPoll()
      if (props.catalog) emit('catalog-generated')
      else emit('baked', props.target.id)
    } else if (data.status === 'error') {
      stopPoll()
      job.value = data
      phase.value = 'error'
    } else if (data.status === 'running') {
      job.value = data
    }
  } catch { /* 单次轮询失败静默重试 */ }
}

async function start() {
  if (needPull.value && !online.value.length) return
  phase.value = 'progress'
  try {
    const r = await fetch(props.catalog ? '/api/catalog/generate' : '/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        props.catalog
          ? { serial: selectedSerial.value ?? undefined }
          : { painting: props.target.id, serial: selectedSerial.value ?? undefined },
      ),
    })
    const body = await r.json()
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
    job.value = body.job
    stopPoll()
    pollTimer = setInterval(pollOnce, 1500)
  } catch (err) {
    job.value = { error: err.message, log: [] }
    phase.value = 'error'
  }
}

function close() {
  stopPoll()
  emit('close')
}

watch(
  () => [props.target, props.catalog],
  ([target, catalog]) => {
    stopPoll()
    if (target || catalog) {
      // mobile 模式无确认/设备步骤：直接进进度态，进度/错误由父层推送
      phase.value = props.mobile ? 'progress' : 'confirm'
      job.value = null
      if (!props.mobile) loadDevices()
    }
  },
)
onBeforeUnmount(() => {
  stopPoll()
  document.removeEventListener('click', onDocClick)
})
</script>

<template>
  <div v-if="isOpen" class="overlay" @click.self="shownPhase !== 'progress' && close()">
    <div class="dialog">
      <!-- 进度态不给关闭钮（提取中途不可弃），锁死浮层防乱点；确认/错误态可关 -->
      <button v-if="shownPhase !== 'progress'" class="close" type="button" title="关闭" @click="close">
        <X :size="16" />
      </button>

      <!-- 确认态：bundle 全在盘时不要求设备（needPull=false 只提示直接烘焙）；
           需要拉取时展示 adb 设备，无在线设备禁用确认。mobile 模式无此态（直进进度） -->
      <template v-if="shownPhase === 'confirm'">
        <h3 class="title">{{ catalog ? '生成皮肤目录？' : needPull ? `拉取皮肤「${targetLabel}」？` : `烘焙皮肤「${targetLabel}」？` }}</h3>
        <p v-if="catalog" class="hint">将从设备拉取资源索引与数据表并生成本地皮肤目录，完成后侧栏展示全部皮肤。</p>
        <p v-else-if="needPull" class="hint">将从设备拉取 bundle 并解包烘焙到 models/，完成后自动加载。</p>
        <p v-else class="hint cached">本地已缓存 bundle，直接解包烘焙，无需连接设备。</p>
        <p v-if="isDual && needPull" class="hint dual">双形态皮肤会同时拉取 L2D 与 Ani 两套资源。</p>
        <template v-if="needPull">
          <div v-if="!deviceReady" class="device loading">正在检测设备…</div>
          <!-- 设备行：下拉框（自定义弹层对齐浮层主题）+ 重检按钮；无设备态也要能手动重查 -->
          <div v-else class="device-row">
            <div v-if="online.length" ref="menuRoot" class="select-wrap">
              <button type="button" class="select-trigger" @click="deviceMenuOpen = !deviceMenuOpen">
                <span>{{ selectedDevice ? deviceLabel(selectedDevice) : '选择设备' }}</span>
                <ChevronDown :size="14" class="chev" :class="{ open: deviceMenuOpen }" />
              </button>
              <ul v-if="deviceMenuOpen" class="device-menu">
                <li v-for="d in online" :key="d.serial">
                  <button type="button" :class="{ on: d.serial === selectedSerial }" :title="deviceLabel(d)"
                    @click="selectDevice(d.serial)">
                    <span>{{ deviceLabel(d) }}</span>
                    <Check v-if="d.serial === selectedSerial" :size="13" />
                  </button>
                </li>
              </ul>
            </div>
            <p v-else class="device none">未检测到 adb 设备，请先连接模拟器/手机</p>
            <button class="refresh" type="button" title="重新检测设备" @click="loadDevices">
              <RefreshCw :size="14" />
            </button>
          </div>
        </template>
        <div class="actions">
          <button class="btn" type="button" @click="close">取消</button>
          <button class="btn primary" type="button" :disabled="needPull && (!deviceReady || !online.length)"
            @click="start">
            {{ catalog ? '开始生成' : needPull ? '确认拉取' : '确认烘焙' }}
          </button>
        </div>
      </template>

      <!-- 进度态：进度条（不定态走滑动动画），不再刷日志 -->
      <template v-else-if="shownPhase === 'progress'">
        <h3 class="title">{{ progress?.label ?? phaseText }}</h3>
        <div class="bar" :class="{ indeterminate: progress?.percent == null }">
          <div class="fill" :style="progress?.percent != null ? { width: progress.percent + '%' } : null" />
        </div>
        <p class="pct">{{ progress?.percent != null ? Math.round(progress.percent) + '%' : '处理中…' }}</p>
      </template>

      <!-- 失败态：错误原文 + 重试（mobile 错误由父层推送，重试交回父层重跑） -->
      <template v-else>
        <h3 class="title">{{ catalog ? '生成目录失败' : mobile ? '提取失败' : '拉取失败' }}</h3>
        <pre class="log error">{{ mobile ? mobileError : job?.error }}</pre>
        <pre v-if="logTail" class="log">{{ logTail }}</pre>
        <div class="actions">
          <button class="btn" type="button" @click="close">关闭</button>
          <button v-if="mobile" class="btn primary" type="button" @click="emit('retry')">重试</button>
          <button v-else class="btn primary" type="button" @click="start">重试</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
}

/* 对齐 SkinTab .panel 的浮层主题；宽度按设备条目（型号+serial+端口数）单行放下取值 */
.dialog {
  position: relative;
  width: 480px;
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
  margin: 0 0 10px;
  font: 600 15px/1.4 system-ui, sans-serif;
}

.hint {
  margin: 0 0 12px;
  color: #8a8a93;
  font: 500 12px/1.5 system-ui, sans-serif;
}

.hint.dual {
  margin-top: -8px;
  color: #4fc08d;
}

/* 本地缓存直接烘焙的提示：与双形态提示同色系（放行语义） */
.hint.cached {
  color: #4fc08d;
}

.device {
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
  color: #c8c8d0;
  font: 500 13px/1.6 system-ui, sans-serif;
}

.device.none {
  color: #e05a5a;
}

.device.loading {
  color: #8a8a93;
}

/* 设备行：下拉框/无设备提示 + 重检按钮并排 */
.device-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  margin: 0 0 12px;
}

.device-row .select-wrap,
.device-row .device.none {
  flex: 1;
  min-width: 0;
  margin: 0;
}

.device-row .device.none {
  align-self: center;
}

.device-row .refresh {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: #8a8a93;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}

.device-row .refresh:hover {
  border-color: rgba(255, 255, 255, 0.22);
  color: #e8e8ee;
}

/* 自定义设备下拉：触发器 + 弹出菜单（原生 select 的系统弹层深色主题下不可控） */
.select-wrap {
  position: relative;
}

.select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: #c8c8d0;
  font: 500 13px/1.4 system-ui, sans-serif;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s;
}

.select-trigger:hover,
.select-trigger:focus {
  outline: none;
  border-color: rgba(255, 255, 255, 0.22);
}

.chev {
  flex: none;
  color: #8a8a93;
  transition: transform 0.15s;
}

.chev.open {
  transform: rotate(180deg);
}

.device-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  left: 0;
  z-index: 5;
  max-height: 180px;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(16, 16, 20, 0.95);
  backdrop-filter: blur(12px);
}

.device-menu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #c8c8d0;
  font: 500 13px/1.4 system-ui, sans-serif;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

/* 条目文案单行截断（超长 serial 场景保菜单高度整齐），截断语义由 title 兜底 */
.device-menu button span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-menu button:hover {
  background: rgba(255, 255, 255, 0.06);
  color: #e8e8ee;
}

.device-menu button.on {
  color: #4fc08d;
}

.log {
  max-height: 160px;
  margin: 0 0 12px;
  padding: 8px 10px;
  overflow-y: auto;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: #c8c8d0;
  font: 400 11px/1.5 ui-monospace, monospace;
  white-space: pre-wrap;
  word-break: break-all;
}

.log.error {
  color: #e05a5a;
}

/* 进度条：定态按百分比填充，不定态走来回滑动动画 */
.bar {
  height: 8px;
  margin: 0 0 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.fill {
  height: 100%;
  border-radius: 999px;
  background: #4fc08d;
  transition: width 0.3s ease;
}

.bar.indeterminate .fill {
  width: 30%;
  animation: slide 1.2s ease-in-out infinite;
}

@keyframes slide {
  from {
    transform: translateX(-110%);
  }

  to {
    transform: translateX(440%);
  }
}

.pct {
  margin: 0;
  color: #8a8a93;
  font: 500 12px/1.4 system-ui, sans-serif;
  text-align: right;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.btn {
  padding: 7px 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: #c8c8d0;
  font: 500 13px/1.4 system-ui, sans-serif;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #e8e8ee;
}

.btn.primary {
  border-color: #4fc08d;
  background: rgba(79, 192, 141, 0.12);
  color: #4fc08d;
}

.btn.primary:hover {
  background: rgba(79, 192, 141, 0.22);
}

.btn.primary:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
