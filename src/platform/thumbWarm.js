// 侧栏缩略图预热开关与触发：dev server 的 /api/thumb/warm?start=1 幂等后台预热
// （运行中重复调用只回进度），把全量目录 dock 卡渐进补全进缩略图仓库，之后侧栏滚动
// 与刷新不再依赖设备在线——设备只需在预热窗口期间在线，浏览期完全离线可看。
// 开关 localStorage 持久化，高配机默认开（核数与内存双达标）；消费方：Stage 设置面板
// 绑定开关、App 目录生成完成后立发首轮，周期触发兜底自愈（目录晚于生成、dev server
// 重启、上一轮有失败的下轮自动补跑——预热每轮遍历全部未入库条目）。

import { ref, watch } from "vue";

const KEY = "l2d.thumbWarm";
const highEnd =
  (navigator.hardwareConcurrency ?? 4) >= 8 && (navigator.deviceMemory ?? 4) >= 8;

export const thumbWarm = ref(
  localStorage.getItem(KEY) === "1" ||
    (localStorage.getItem(KEY) === null && highEnd),
);
watch(thumbWarm, (v) => localStorage.setItem(KEY, v ? "1" : "0"));

/** 幂等触发一轮后台预热（未开档/服务不在场静默） */
export function kickThumbWarm() {
  if (thumbWarm.value) fetch("/api/thumb/warm?start=1").catch(() => {});
}

// 模块级触发：开关翻转立发一轮；2 分钟周期兜底跨组件装卸持续生效
watch(thumbWarm, kickThumbWarm, { immediate: true });
setInterval(kickThumbWarm, 120000);
