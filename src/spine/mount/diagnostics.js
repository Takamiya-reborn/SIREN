/** spine 挂载链内嵌诊断（常驻静默，条件触发）：停格取证看门狗。 */
import { Ticker } from "pixi.js";

/** spine 停格取证（常驻静默，条件触发）：骨骼姿态指纹连续 2s 不变（渲染中）时倾倒
 * 更新链全量状态一次。键只取姿态（多骨骼世界坐标），trackTime 不进键——"时间走、
 * 姿态停"（NaN 扩散 / 混出悬挂）正是要落网的形态。pixi-spine 的 autoUpdate 藏在
 * updateTransform（仅被渲染时调用），断点谱系：app.ticker 停摆、dt≈0、轨道
 * timeScale=0、NaN 扩散、换挂后旧模型未拆（舞台普查字段定位）。
 * 模型换挂（stale）自摘；揭幕闸门等待期与新模型未上台期间不判停（定格是设计态）。 */
export function installSpineFreezeWatchdog(ctx, app, model, stale) {
  let lastKey = null;
  let frozenMs = 0;
  let reported = false;
  const poseKey = () => {
    // 散采样几根骨骼的世界坐标：单骨可能静态，全 NaN 时 toFixed 落 "NaN" 恒变字符串
    const bones = model.skeleton?.bones ?? [];
    return [1, 5, 10, 20]
      .map((i) => bones[i])
      .filter(Boolean)
      .map((b) => `${b.worldX?.toFixed(2)},${b.worldY?.toFixed(2)}`)
      .join("|");
  };
  const dump = () => ({
    fps: Math.round(app.ticker.FPS),
    tickerStarted: app.ticker.started,
    sharedTicker: { started: Ticker.shared.started, count: Ticker.shared.count },
    visibility: document.visibilityState,
    autoUpdate: model.autoUpdate,
    updateTransformIsAuto: String(model.updateTransform).includes("autoUpdate"),
    lastTime: model.lastTime,
    wallClock: Date.now(),
    revealHold: !!ctx._revealHold,
    stateTimeScale: model.state?.timeScale,
    tracks: (model.state?.tracks ?? [])
      .filter(Boolean)
      .map((t) => ({
        anim: t.animation?.name,
        trackTime: t.trackTime,
        timeScale: t.timeScale,
        loop: t.loop,
        delay: t.delay,
      })),
    boneSample: (() => {
      const b = model.skeleton?.bones?.[1];
      return b ? { name: b.data?.name, worldX: b.worldX, worldY: b.worldY } : null;
    })(),
    // 舞台普查：双模型叠台（旧模型未拆冻在上层）时这里会出现第二个 spine
    stageChildren: app.stage.children.map((c) =>
      c === model ? "本模型" : c.skeleton ? "其他spine" : c.constructor?.name ?? "?",
    ),
  });
  const wd = () => {
    if (reported || stale()) {
      app.ticker.remove(wd);
      return;
    }
    // 模型未上台（闸门等待期/换挂窗口）不判停
    if (!model.parent || ctx._revealHold) {
      frozenMs = 0;
      return;
    }
    const key = poseKey();
    if (key === lastKey) {
      frozenMs += app.ticker.deltaMS;
      if (frozenMs >= 2000 && app.ticker.FPS > 5) {
        // fps>5：渲染在跑而姿态不动，才是停格（整个 ticker 停摆属页面级问题不取证）
        reported = true;
        console.warn("[spine] 停格取证:", JSON.stringify(dump()));
      }
    } else {
      frozenMs = 0;
      lastKey = key;
    }
  };
  app.ticker.add(wd);
}
