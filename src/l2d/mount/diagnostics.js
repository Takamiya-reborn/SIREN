/** 挂载链内嵌诊断（常驻静默，条件触发）：锚点元凶自动取证与帧探针。 */
import { Ticker } from "pixi.js";
import { anchorCulpritSweep } from "../../interaction/hints/anchorSweep.js";

/** 点消失类问题的自动取证（l2dMount 的 motionStart 处理器一行调用）：起播 3s 后若过半
 * 交互点出画，跑一次元凶扫描（逐参数写 moc 默认看锚点是否归位，点名失控参数；单参全败
 * 再跑全量还原测试，切开"多参数耦合"与"参数系外损坏"）。条件触发、每模型至多一次，
 * 常态静默；逐点状态与参数值榜的常规读数在 HUD 交互点/状态组，console 不再定时倾倒。
 * @param ctx 舞台上下文（读 ctx.hud.value?.dots / ctx.runtime / ctx._anchorSwept）
 * @param stale () => boolean 挂载时序令牌过期判定
 */
export function maybeAnchorSweep(ctx, stale) {
  if (ctx._anchorSwept) return;
  setTimeout(() => {
    if (stale() || !ctx.runtime || ctx._anchorSwept) return;
    const dots = ctx.hud.value?.dots ?? [];
    const gone = dots.filter((d2) => /出画/.test(d2.status)).length;
    if (!dots.length || gone <= dots.length / 2) return;
    ctx._anchorSwept = true;
    const { culprits, fixAll, probe } = anchorCulpritSweep(
      ctx.model,
      dots.find((d2) => d2.mx != null)?.name ?? "touch_drag1",
    );
    console.log(
      "[l2d:culprit] 单参可归位 ×" +
        culprits.length +
        " | 全量还原:" +
        (fixAll ? "锚点回位(多参数耦合错值)" : "仍不回位(参数系外损坏)") +
        " | 读数核对:" +
        JSON.stringify(probe) +
        "\n" +
        culprits
          .map((c) => `  ${c.id} 当前${c.cur.toFixed(2)} → moc默认${c.def.toFixed(2)} 即归位`)
          .join("\n"),
    );
  }, 3000);
}

/** 临时诊断：挂载后 60 帧内观察更新链。探针挂在 app.ticker（NORMAL 优先级、晚于既有回调），读数判读：
 *   - 探针静默 -> app.ticker 某个回调每帧抛异常，整帧（含渲染）被杀
 *   - 打印但 model.deltaTime≈0 -> Ticker.shared 没在给模型送 tick（autoUpdate 注册/摘除链断），模型停在首帧姿态
 *   - 打印且 deltaTime≈16.7 -> 更新链正常，问题在更深处（motionManager 等） */
export function installFrameProbe(app, model) {
  let probeFrames = 0;
  const probe = () => {
    if (++probeFrames > 60) {
      app.ticker.remove(probe);
      return;
    }
    if (probeFrames % 30 === 0) {
      console.log(
        `[l2d] 帧探针 ${probeFrames}: deltaTime=${model.deltaTime.toFixed(1)}` +
          ` Ticker.shared=${Ticker.shared.count}个监听(started=${Ticker.shared.started})` +
          ` autoUpdate=${model.autoUpdate}`,
      );
    }
  };
  app.ticker.add(probe);
}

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
