/**
 * 帧耗时剖析：按子系统拆分每帧 CPU 开销（EMA 平滑），供 HUD 调试面板读数。
 * 测量口径（pixi v6 渲染时序）：
 * - modelMs  皮肤模型 CPU 更新：L2D = internalModel.update（动作求值+物理+各层落笔），
 *            spine = 各分区 skeleton.update（autoUpdate 在渲染 pass 内被 updateTransform 调起）
 * - drawMs   L2D 内核网格重建 + GL 提交（internalModel.draw）；spine/静态无此项
 * - renderMs pixi 整帧渲染（renderer.render，含上面两项与场景图遍历/批量提交）
 * - orchMs / hintsMs / hudMs 舞台 ticker 回调三段（参数机步进 / 交互点提示层 / HUD 读数组装），
 *            在 hud/index.js 的 ticker 回调内分段计时写入
 * 各项按帧 EMA（α=0.1）平滑，跨帧读数稳定；attach 在每次换挂后重新包装新模型。
 */

const ATTACHED = Symbol("frameStats.attached");

export function createFrameStats() {
  const ema = (k, v) => (stats[k] = stats[k] * 0.9 + v * 0.1);
  const stats = {
    /** 皮肤模型 CPU 更新（L2D 动作求值+物理 / spine 骨骼求值） */
    modelMs: 0,
    /** L2D 内核网格重建+GL 提交（spine/静态无此项） */
    drawMs: 0,
    /** pixi 整帧渲染（含模型更新与场景图遍历） */
    renderMs: 0,
    /** 舞台 ticker 回调三段：参数机步进 / 交互点提示层 / HUD 读数组装 */
    orchMs: 0,
    hintsMs: 0,
    hudMs: 0,
    /** 记一笔 EMA（hud/index.js 的 ticker 分段计时写 orchMs/hintsMs/hudMs 用） */
    sample(key, ms) {
      ema(key, ms);
    },
    /** 换挂后包装新模型的逐帧更新入口：L2D 包 internalModel.update/draw，spine 包各分区 update */
    attach(model) {
      if (!model || model[ATTACHED]) return;
      model[ATTACHED] = true;
      if (model.internalModel) {
        const im = model.internalModel;
        const origUpdate = im.update.bind(im);
        im.update = (dt, now) => {
          const t0 = performance.now();
          origUpdate(dt, now);
          ema("modelMs", performance.now() - t0);
        };
        const origDraw = im.draw.bind(im);
        im.draw = (gl) => {
          const t0 = performance.now();
          origDraw(gl);
          ema("drawMs", performance.now() - t0);
        };
        return;
      }
      // 分层 spine 预制体是 Container 壳，逐分区包装（autoUpdate 的 update 由
      // updateTransform 经实例属性查找进包装层，单骨架实例同样走实例属性命中）
      for (const part of model.children ?? []) {
        if (part?.spineData && !part[ATTACHED]) {
          part[ATTACHED] = true;
          const origUpdate = part.update.bind(part);
          part.update = (dt) => {
            const t0 = performance.now();
            origUpdate(dt);
            ema("modelMs", performance.now() - t0);
          };
        }
      }
    },
    /** 包装 pixi 渲染入口（Application.render 经实例属性查找调到包装层）；每个 app 只包一次 */
    wrapRenderer(app) {
      if (!app || app[ATTACHED]) return;
      app[ATTACHED] = true;
      const r = app.renderer;
      const origRender = r.render.bind(r);
      r.render = (...args) => {
        const t0 = performance.now();
        origRender(...args);
        ema("renderMs", performance.now() - t0);
      };
    },
  };
  return stats;
}
