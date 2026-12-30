<script setup>
import { computed } from 'vue'
import {
  cacheState,
  clearAllCachedSkins,
  closeCacheManager,
  removeCachedSkin,
} from '../mobile/cacheManager.js'
import { isOfflineMode } from '../mobile/manifest.js'

function formatBytes(bytes) {
  if (!bytes) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

const skinCount = computed(() => cacheState.items.filter((i) => !i.isChangeSkin).length)
const totalLabel = computed(() => formatBytes(cacheState.totalSize) || '0 KB')
</script>

<template>
  <div v-if="cacheState.open" class="cache-mask" @click.self="closeCacheManager()">
    <div class="cache-card">
      <div class="cache-head">
        <h3>本地皮肤缓存</h3>
        <span class="cache-meta">
          共 {{ skinCount }} 套皮肤<template v-if="cacheState.thumbCount"> · {{ cacheState.thumbCount }} 张缩略图</template> · 占用 {{ totalLabel }}
          <em v-if="isOfflineMode()"> · 离线模式</em>
        </span>
      </div>

      <p v-if="cacheState.loading" class="cache-empty">正在统计本地缓存…</p>
      <p v-else-if="!cacheState.items.length && !cacheState.thumbCount" class="cache-empty">
        暂无本地皮肤缓存（点开过的皮肤会自动保存在本地，支持无 Shizuku 离线查看）
      </p>

      <ul v-else class="cache-list">
        <li v-if="cacheState.thumbCount" class="cache-row">
          <div class="cache-info">
            <span class="cache-name">目录缩略图缓存</span>
            <span class="cache-sub">共 {{ cacheState.thumbCount }} 张 · {{ formatBytes(cacheState.thumbSize) || '0 KB' }}</span>
          </div>
        </li>
        <li v-for="item in cacheState.items" :key="item.dir" class="cache-row">
          <div class="cache-info">
            <span class="cache-name">{{ item.label }}</span>
            <span class="cache-sub">{{ item.sub }} · {{ formatBytes(item.size) || '0 KB' }}</span>
          </div>
          <button
            class="btn-del"
            type="button"
            :disabled="cacheState.clearing"
            @click="removeCachedSkin(item)"
          >
            删除
          </button>
        </li>
      </ul>

      <div class="cache-actions">
        <template v-if="cacheState.items.length || cacheState.thumbCount">
          <button
            v-if="!cacheState.confirmClear"
            class="btn-danger"
            type="button"
            :disabled="cacheState.clearing"
            @click="cacheState.confirmClear = true"
          >
            清空全部缓存
          </button>
          <button
            v-else
            class="btn-danger confirm"
            type="button"
            :disabled="cacheState.clearing"
            @click="clearAllCachedSkins()"
          >
            {{ cacheState.clearing ? '清理中…' : '确认清空全部？' }}
          </button>
        </template>
        <button
          class="btn-close"
          type="button"
          :disabled="cacheState.clearing"
          @click="closeCacheManager()"
        >
          关闭
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cache-mask {
  position: absolute;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(8, 10, 14, 0.72);
  backdrop-filter: blur(4px);
}

.cache-card {
  width: min(460px, 88vw);
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 22px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(20, 24, 32, 0.96);
  color: #e8e8ee;
}

.cache-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cache-head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.cache-meta {
  font-size: 12px;
  color: #4fc08d;
}

.cache-meta em {
  font-style: normal;
  color: #f0c975;
}

.cache-empty {
  margin: 12px 0;
  font-size: 13px;
  line-height: 1.6;
  color: #9aa3b2;
  text-align: center;
}

.cache-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 46vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cache-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
}

.cache-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cache-name {
  font-size: 13px;
  font-weight: 600;
  color: #e8e8ee;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cache-sub {
  font-size: 11.5px;
  color: #9aa3b2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btn-del {
  flex: none;
  padding: 5px 11px;
  border-radius: 7px;
  border: 1px solid rgba(242, 139, 130, 0.4);
  background: transparent;
  color: #f28b82;
  font-size: 12px;
  cursor: pointer;
}

.cache-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 2px;
}

.btn-danger,
.btn-close {
  padding: 7px 14px;
  border-radius: 8px;
  font-size: 13px;
  cursor: pointer;
}

.btn-danger {
  border: 1px solid rgba(242, 139, 130, 0.5);
  background: transparent;
  color: #f28b82;
}

.btn-danger.confirm {
  border-color: #e05a4f;
  background: #e05a4f;
  color: #fff;
  font-weight: 600;
}

.btn-close {
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: transparent;
  color: #cdd5e0;
}
</style>
