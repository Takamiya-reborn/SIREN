/** 舞台生命周期：pixi Application 创建/销毁、DPR 监听、原生指针监听挂摘、ticker 装配
 * （提示层/涟漪/誓约戒指/HUD 每帧回调/FPS 采样）、ResizeObserver 重取景。
 * 消费方 Stage.vue（onMounted 调 mount、onBeforeUnmount 调 unmount）。 */
import { Application, MIPMAP_MODES, Ticker } from "pixi.js";
import { CubismShader_WebGL } from "pixi-live2d-display/cubism4";
import { createInteractionHints } from "../../l2d/interaction";
import { createClickEffect } from "../../stage/clickEffect";
import { createOathRing } from "../../l2d/fx/ring";
import { createTickerCallback } from "../../l2d/hud/index.js";
import { mountModel } from "../../stage/mount.js";
import { createFrameStats } from "../../stage/frameStats.js";
import {
  applyClippingMaskSize,
  applyTextureQuality,
  computeEffectiveResolution,
  getQuality,
  resolveClippingMaskSize,
} from "../../stage/stageQuality.js";
import { runQualityResetHooks } from "../../stage/renderQuality.js";

/**
 * @param deps ctx 舞台上下文、canvasHost 模板 ref、gestures 手势处理器（createGestures 产物）、
 *   showHints/hideZones/showRipple/showRing 开关 ref、renderQuality 画质档位 ref、
 *   fps 读数 ref、modelUrl () => string 当前模型地址取值器、
 *   devMode/showDebug/showInject HUD 可见性 ref（读数组装门控，见 createTickerCallback）
 */
export function createStageLifecycle(deps) {
  const {
    ctx,
    canvasHost,
    gestures,
    showHints,
    hideZones,
    showRipple,
    showRing,
    renderQuality,
    fps,
    devMode,
    showDebug,
    showInject,
  } = deps;
  let app = null;
  let view = null;
  let rippleCtl = null;
  let resizeObserver = null;
  let dprQuery = null;
  let fpsTimer = null;

  /** 恒定锁帧（游戏本体节拍，Unity 60fps 同款）：模型 autoUpdate 挂在 Ticker.shared，
   * 两个 ticker 一起盖。跳帧时 ticker 的 deltaMS 仍为真实流逝时间，机器 step 的 dt 语义不变。
   * 闸值取 63 而非 60：pixi v6 节流对帧间隔做整毫秒截断（delta |0）再与 1000/maxFPS 比对，
   * 60Hz 下间隔 16.7ms 截成 16 < 16.67 恒被拒、120Hz 下更差——63 把门槛放宽到 15.87ms，
   * 60/120Hz 每帧 rAF 都能过闸（表现仍锁在 60），144Hz 收敛到 48 不空转 */
  function applyFrameLock() {
    app.ticker.maxFPS = 63;
    Ticker.shared.maxFPS = 63;
  }

  /** 当前画质档位取值器：依赖未就绪时回落模块级档位（localStorage 读档值） */
  function currentQuality() {
    return renderQuality?.value ?? getQuality();
  }

  /** 当前挂载是否走移动端链（siren:// 原生壳）：分辨率取预设的移动端钳制档 */
  function isMobileUrl() {
    const u = deps.modelUrl?.();
    return typeof u === "string" && u.startsWith("siren://");
  }

  /** 按设备像素比与画质档位计算渲染分辨率（超清/极致档超采样，受 GPU 帧缓冲上限钳制；
   * 移动端取预设的分辨率钳制档） */
  function currentResolution() {
    const el = canvasHost.value;
    const gl = app?.renderer?.gl;
    const maxRb = gl ? gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) : 4096;
    return computeEffectiveResolution({
      dpr: window.devicePixelRatio || 1,
      width: el?.clientWidth || window.innerWidth || 0,
      height: el?.clientHeight || window.innerHeight || 0,
      quality: currentQuality(),
      isMobile: isMobileUrl(),
      maxRenderbufferSize: maxRb || 4096,
    });
  }

  function applyResolution() {
    if (!app) return;
    const target = currentResolution();
    if (app.renderer.resolution === target) return;
    app.renderer.resolution = target;
    resizeCanvas(); // 按 CSS 尺寸以新分辨率重建缓冲
  }

  /** 画布尺寸与取景一次到位：renderer.resize 后立刻 fitModel（screen 尺寸刚更新） */
  function resizeCanvas() {
    if (!app) return;
    const el = canvasHost.value;
    app.renderer.resize(el?.clientWidth || window.innerWidth, el?.clientHeight || window.innerHeight);
    ctx.camera?.fitModel();
  }

  /** 原地刷新当前舞台画质（分辨率倍率 + Cubism 遮罩缓冲 + 已挂贴图各向异性/mipmap），换档即时生效无需重挂 */
  function applyQuality() {
    if (!app) return;
    applyResolution();
    const quality = currentQuality();
    const gl = app.renderer?.gl;
    const maxTex = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 4096;
    let touched = 0;
    const model = ctx.model;
    if (model?.internalModel) {
      // L2D：遮罩缓冲 + 模型贴图
      applyClippingMaskSize(model.internalModel, resolveClippingMaskSize(quality, maxTex));
      for (const tex of model.textures ?? []) {
        if (applyTextureQuality(tex?.baseTexture, quality, { mipmapModes: MIPMAP_MODES })) touched++;
      }
    } else if (model?.texture?.baseTexture) {
      // 静态立绘：单 Sprite 贴图
      if (applyTextureQuality(model.texture.baseTexture, quality, { mipmapModes: MIPMAP_MODES })) touched++;
    }
    if (ctx._imageBg?.texture?.baseTexture) {
      if (applyTextureQuality(ctx._imageBg.texture.baseTexture, quality, { mipmapModes: MIPMAP_MODES })) touched++;
    }
    for (const bt of ctx._spineTextures ?? []) {
      if (applyTextureQuality(bt, quality, { mipmapModes: MIPMAP_MODES })) touched++;
    }
    console.info(
      `[quality] ${quality}：dpr=${window.devicePixelRatio || 1} resolution=${app.renderer.resolution} ` +
        `buffer=${app.view.width}x${app.view.height} 遮罩=${resolveClippingMaskSize(quality, maxTex)} 贴图刷新=${touched}`,
    );
  }

  /** DPR 变化只会改变 matchMedia 的匹配结果，用一次性查询实现持续监听。 */
  function watchDpr() {
    dprQuery?.removeEventListener("change", onDprChange);
    dprQuery = window.matchMedia(
      `(resolution: ${window.devicePixelRatio || 1}dppx)`,
    );
    dprQuery.addEventListener("change", onDprChange);
  }

  function onDprChange() {
    applyResolution();
    watchDpr(); // 重新挂到新的 DPR 值上
  }

  // 画布尺寸手动接管（不用 pixi resizeTo：它的 window resize 监听按 rAF 节流，拖拽窗口
  // 时每帧都 renderer.resize——帧缓冲与 MSAA renderbuffer 按 resolution 全量重建，正是
  // 拉伸窗口卡死的大头）。ResizeObserver 事件压到每 200ms 一次 + 事件停止后收尾一次；
  // 拖拽期间画布尺寸滞后于容器（最多 200ms），换取重建风暴消失
  let lastCanvasApply = 0;
  let canvasApplyTimer = null;
  function scheduleCanvasResize() {
    if (!app) return;
    clearTimeout(canvasApplyTimer);
    if (performance.now() - lastCanvasApply >= 200) {
      resizeCanvas();
      lastCanvasApply = performance.now();
    } else {
      canvasApplyTimer = setTimeout(() => {
        canvasApplyTimer = null;
        if (!app) return;
        resizeCanvas();
        lastCanvasApply = performance.now();
      }, 200);
    }
  }

  async function mount() {
    console.info(`[perf] Stage mount 开始 ${Math.round(performance.now())}ms`);
    // 动作库补丁（渐变归零 / Meta.Loop / idle 确定性选支）从 Stage.vue setup 挪到这条异步
    // 挂载路径：补丁静态依赖 L2D 库，这样库整体留在挂载链的异步 chunk，主包（目录页首载）
    // 不含它。补丁安装一次幂等、activeCtx 随每次挂载更新，语义与原位置一致
    const { installMotionPatches } = await import("../../l2d/motion/patches.js");
    installMotionPatches(ctx);
    // resolution 按设备像素比与画质档位渲染，否则高分屏上 canvas 被拉伸导致模糊；
    // autoDensity 让 canvas 的 CSS 尺寸仍等于容器尺寸，只是内部像素更密。
    // 画布尺寸不交给 pixi resizeTo（window resize 监听逐帧 renderer.resize，拖拽窗口
    // 时帧缓冲重建风暴），由本模块的 ResizeObserver + scheduleCanvasResize 手动接管
    app = new Application({
      backgroundAlpha: 0,
      resolution: currentResolution(),
      autoDensity: true,
      antialias: true,
      powerPreference: "high-performance",
    });
    ctx.app = app;
    ctx.view = app.view;
    // 帧耗时剖析：渲染入口包装 + HUD 调试面板读数（换挂后模型侧包装在 mount.js 收尾补挂）
    ctx.frameStats = createFrameStats();
    ctx.frameStats.wrapRenderer(app);
    resizeCanvas();
    // 建好 GL 上下文后立刻按真实 MAX_RENDERBUFFER_SIZE 再校准一次，防构造期估算越界
    applyResolution();
    // 恒定锁帧 60fps（游戏节拍），无配置项
    applyFrameLock();
    watchDpr();
    view = app.view;
    canvasHost.value.appendChild(view);
    // 调试/探针句柄：外部脚本从 DOM 取舞台实例的唯一契约（消费方见 scripts/tests/probe/pixi_events.mjs）
    canvasHost.value.__pixiApp = app;
    // 指针交互走原生 DOM 事件（pixi v6 事件管线在本项目里不触发，见
    // scripts/tests/probe/pixi_events.mjs；原生路径只依赖 canvas 本身，语义
    // 与 Unity 端一致：按住跟随、松手判定）
    view.addEventListener("pointerdown", gestures.onPointerDown);
    view.addEventListener("pointermove", gestures.onPointerMove);
    view.addEventListener("pointerup", gestures.onPointerUp);
    view.addEventListener("pointercancel", gestures.onPointerCancel);
    view.addEventListener("pointerleave", gestures.onPointerCancel);
    // 交互点提示逐帧跟随模型（顶点/透明度/门控状态都在变），HUD 取其返回读数；
    // 末参取编排器：提示标签按 l2d.json 显示分区驱动的参数（网格名与反应
    // 编号在部分皮肤是错位的，如 shengluyisi_5 的 TouchDrag23 -> touch_drag25）；
    // 再末参 = 调试读数消费方在场（HUD 调试/注入面板开）：关时逐分区读数走省路径
    ctx.hintsCtl = createInteractionHints(
      app,
      () => ctx.runtime,
      () => showHints.value,
      () => ctx.orch,
      () => !hideZones.value,
      () => !!(devMode?.value && (showDebug?.value || showInject?.value)),
    );
    // 触点涟漪：独立于模型，只依赖 canvas 指针事件；update 走同一 ticker
    rippleCtl = createClickEffect(app, view, () => showRipple.value);
    app.ticker.add(() => rippleCtl.update(app.ticker.deltaMS / 1000));
    // 誓约戒指控制层：开关状态读取器传响应式 ref，换挂载时 attach 即按当前状态补账
    ctx.oathRing = createOathRing(() => showRing.value);
    // HUD 读数组装门控：调试/注入面板都不在场上时跳过每帧结构化组装（paramList 全参数
    // 快照等纯读数开销），面板打开后下一帧即恢复
    app.ticker.add(
      createTickerCallback(
        ctx,
        () => !!(devMode?.value && (showDebug?.value || showInject?.value)),
      ),
    );
    // FPS 用 0.5s 窗口帧计数：ticker.FPS 读的 elapsedMS 在节流跳帧期间仍每 rAF 重算，采样会落中
    // 跳帧周期的短读数（锁帧时显示 100+）；ticker 监听器只在帧真正执行的 tick 触发，计数即真实帧率
    let fpsFrames = 0;
    app.ticker.add(() => {
      fpsFrames++;
    });
    fpsTimer = setInterval(() => {
      fps.value = fpsFrames * 2;
      fpsFrames = 0;
    }, 500);
    // ResizeObserver 兼顾窗口变化与容器变化（如侧栏收起/展开）：画布重建 + 取景按 200ms 节流
    resizeObserver = new ResizeObserver(scheduleCanvasResize);
    resizeObserver.observe(canvasHost.value);
    await mountModel(ctx, deps.modelUrl());
  }

  function unmount() {
    // 递增挂载序号使在途异步挂载全部失效，避免 remount/销毁后串写进新舞台
    ctx._mountSeq = (ctx._mountSeq ?? 0) + 1;
    clearTimeout(canvasApplyTimer);
    canvasApplyTimer = null;
    view?.removeEventListener("pointerdown", gestures.onPointerDown);
    view?.removeEventListener("pointermove", gestures.onPointerMove);
    view?.removeEventListener("pointerup", gestures.onPointerUp);
    view?.removeEventListener("pointercancel", gestures.onPointerCancel);
    view?.removeEventListener("pointerleave", gestures.onPointerCancel);
    view = null;
    dprQuery?.removeEventListener("change", onDprChange);
    dprQuery = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    clearInterval(fpsTimer);
    fpsTimer = null;
    rippleCtl?.destroy();
    rippleCtl = null;
    try {
      ctx.hintsCtl?.destroy();
    } catch (e) {
      console.error("[stage] hints 销毁失败", e);
    }
    // 换装转场覆盖层与皮肤挂载链独立，舞台卸载须随 ctx 一并拆。
    // 各销毁步骤包 try：任一步抛错都不许跳过下面的 app.destroy——pixi-spine 的 destroy
    // 走完才摘离父节点，半销毁对象滞留舞台会被本 app ticker 逐帧渲染整帧崩死
    try {
      ctx._changeOverlay?.destroy();
    } catch (e) {
      console.error("[stage] 转场层销毁失败", e);
    }
    ctx._changeOverlay = null;
    // spine 交互状态机的闲聊/表情定时器随舞台卸载一并收掉（回调不得醒在已销毁模型上）
    try {
      ctx.spineInteract?.dispose?.();
    } catch (e) {
      console.error("[stage] spine 交互清理失败", e);
    }
    ctx.spineInteract = null;
    // 静态立绘的指针监听随舞台卸载收掉（face 点击循环的 DOM 侧清理）
    try {
      ctx._imageCleanup?.();
    } catch (e) {
      console.error("[stage] 立绘监听清理失败", e);
    }
    ctx._imageCleanup = null;
    // children:true 收掉 spine 分层壳的全部分区（pixi v6 裸 destroy 只摘离不销毁 children）。
    // 先摘离再销毁：destroy 中途抛错不许把半销毁对象留在渲染树里
    if (ctx.model && ctx.app) ctx.app.stage.removeChild(ctx.model);
    try {
      ctx.model?.destroy({ children: true });
    } catch (e) {
      console.error("[stage] 模型销毁失败", e);
    }
    ctx.model = null;
    canvasHost.value.__pixiApp = null;
    try {
      app?.destroy(true);
    } catch (e) {
      console.error("[stage] app 销毁失败", e);
    }
    ctx.app = null;
    ctx.view = null;
  }

  // 移动端特化：跨 ASTC 直通/解码档位切换时纹理上传路径不同，须干净重建 WebGL 舞台
  // （桌面无 ASTC 分层，永不走此路径；档位权威与原地刷新见 applyQuality）
  async function remount() {
    // 先在旧 GL 上下文仍有效时释放 CubismShader 单例，再卸载舞台与清理 ASTC 纹理缓存
    CubismShader_WebGL.deleteInstance();
    unmount();
    runQualityResetHooks();
    await mount();
  }

  return { applyFrameLock, applyQuality, remount, mount, unmount };
}
