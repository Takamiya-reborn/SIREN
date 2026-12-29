import { reactive } from 'vue'
import { CATALOG } from '../catalog.js'
import { fileStore } from './fileStore.js'
import { refreshOfflineStates } from './manifest.js'
import { clearThumbCache, getThumbCacheStats } from './thumbLoader.js'

export const cacheState = reactive({
  open: false,
  loading: false,
  clearing: false,
  confirmClear: false,
  items: [],
  totalSize: 0,
  thumbCount: 0,
  thumbSize: 0,
})

/** 将扫描到的本地缓存目录补齐皮肤显示名与所属舰名（供缓存管理弹窗展示） */
export function enrichCachedItems(rawItems, catalogEntries = CATALOG.entries) {
  const byId = new Map()
  for (const e of catalogEntries ?? []) {
    byId.set(e.painting, e)
    for (const alt of e.altPaintings ?? []) {
      if (!byId.has(alt)) byId.set(alt, e)
    }
  }
  let totalSize = 0
  const items = (rawItems ?? []).map((item) => {
    totalSize += item.size || 0
    if (item.isChangeSkin) {
      return {
        ...item,
        label: `换装转场缓存`,
        sub: item.id,
      }
    }
    const meta = byId.get(item.id)
    return {
      ...item,
      label: meta?.name ?? item.id,
      sub: meta?.character ? `${meta.character} · ${item.id}` : item.id,
    }
  })
  return { items, totalSize }
}

export async function refreshCacheList() {
  cacheState.loading = true
  try {
    const [raw, thumbs] = await Promise.all([
      fileStore.listCachedSkins(),
      getThumbCacheStats(),
    ])
    const { items, totalSize } = enrichCachedItems(raw)
    cacheState.items = items
    cacheState.thumbCount = thumbs.count
    cacheState.thumbSize = thumbs.size
    cacheState.totalSize = totalSize + thumbs.size
  } finally {
    cacheState.loading = false
  }
}

export async function openCacheManager() {
  cacheState.open = true
  cacheState.confirmClear = false
  await refreshCacheList()
}

export function closeCacheManager() {
  if (cacheState.clearing) return
  cacheState.open = false
  cacheState.confirmClear = false
}

export async function removeCachedSkin(item) {
  if (!item?.dir || cacheState.clearing) return
  cacheState.clearing = true
  try {
    await fileStore.deleteCachedSkin(item.dir)
    await refreshCacheList()
    await refreshOfflineStates()
  } finally {
    cacheState.clearing = false
  }
}

export async function clearAllCachedSkins() {
  if (cacheState.clearing) return
  cacheState.clearing = true
  try {
    await fileStore.clearCache()
    await clearThumbCache()
    cacheState.confirmClear = false
    await refreshCacheList()
    await refreshOfflineStates()
  } finally {
    cacheState.clearing = false
  }
}
