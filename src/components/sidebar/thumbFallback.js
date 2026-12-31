// 侧栏缩略图回退链（已烘焙条目用模型实渲染 thumb，不经过这里）：
// 未烘焙条目 thumb 为 null 时走 dev server /api/thumb——游戏自带 shipyardicon dock 卡
// 小包，服务端按需拉取解码入缩略图仓库（.tmp/thumbs.sqlite 单文件，设备离线时已取过
// 的仍可出图）。设备只对 dock 展示过/拥有的皮肤下载 dock 卡：404 条目记入失败表，
// 本会话不再重复请求，卡片恒显占位块。失败表不持久化，刷新页面即重试（设备可能已拉回新资源）。
import { reactive } from "vue";

/** 请求过且 404 的 painting 名集合 */
export const thumbFailures = reactive(new Set());

export function thumbFallbackUrl(painting) {
  return `/api/thumb?painting=${encodeURIComponent(painting)}`;
}

export function markThumbFailed(painting) {
  thumbFailures.add(painting);
}
