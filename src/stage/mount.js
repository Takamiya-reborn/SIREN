/**
 * 模型挂载总入口：按 url 分流 L2D（l2dMount.js）、Ani spine（spineMount.js）与
 * 纯静态立绘（imageMount.js）三条挂载链，各链动态 import。
 * 复位缓动登记、Breath 移除、trackMotionStart 补账等装配语义见各链内注释；写回
 * ctx.model / ctx.runtime / ctx.orch / ctx.l2dOffset / ctx.fades。
 */

/**
 * @param ctx 舞台上下文（见 stage/Stage.vue）：要求 ctx.camera（camera.js）、
 *   ctx.actions（actions.js）、ctx.hintsCtl（hints 提示层控制器）已就位
 * @param {string} url 模型 model3.json 地址
 */
export async function mountModel(ctx, url) {
  // 形态切换黑幕（App 缺换出动画方向的黑屏补偿）：无论哪条链收场（完成/失败），黑幕都随
  // 挂载收尾撤下——挂载失败时黑幕也不能滞留，宁可露出错误状态字
  const settle = () => ctx._curtain?.(false);
  // Ani（spine）皮肤走独立挂载链（无交互状态机，pixi-spine 3.8 渲染）；动态 import
  // 使 pixi-spine 不进舞台主包
  try {
    if (url.endsWith(".spine.json")) {
      const { mountSpineModel } = await import("../spine/mount/spineMount.js");
      return await mountSpineModel(ctx, url);
    }
    // 纯静态立绘（image.json 元数据 + 贴图 PNG）：无动作无交互，极薄挂载链
    if (url.endsWith(".image.json")) {
      const { mountImageModel } = await import("../image/mount/imageMount.js");
      return await mountImageModel(ctx, url);
    }
    const { mountL2dModel } = await import("../l2d/mount/l2dMount.js");
    ctx._mounting = true;
    try {
      await mountL2dModel(ctx, url);
    } catch (err) {
      // 挂载失败不静默——任何一步出错都显式上报；带 url 便于区分是哪个皮肤
      console.error("[l2d] 模型挂载失败", url, err);
      ctx.status.value = `加载失败:${err?.message ?? err}（${url}）`;
    } finally {
      ctx._mounting = false;
    }
  } finally {
    // 帧耗时剖析挂新模型（换挂后旧包装随旧模型废弃；挂载失败 ctx.model 为空则跳过）
    ctx.frameStats?.attach(ctx.model);
    settle();
  }
}
