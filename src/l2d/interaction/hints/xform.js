/** 模型空间 → 舞台全局坐标的逐帧变换工具（消费方 hints/index.js、judgeRings.js）：提示层每帧逐顶点变换，走的路径必须零分配零重算。 */

import { Point } from "pixi.js";

/** 输入/输出共用一对模块级 Point：所有调用点都是"取回后立即读 x/y"的顺序消费，无人持有返回值跨调用 */
const inPt = new Point();
const outPt = new Point();

/**
 * 模型空间 (x,y) 转舞台全局坐标：共享 Point 复用 + skipUpdate 跳过递归 updateTransform
 * （默认 false 时每次调用都沿父链重算变换，逐顶点 × 每帧是提示层最大头开销）。
 * skipUpdate 读的是上一次渲染推进的 worldTransform——ticker 时点本帧变换还没跑，语义上
 * 与旧行为（实时 updateTransform）差半帧，提示层本来就是跟随诊断视图，可接受
 * @returns outPt（x/y 立即取用，勿存引用）
 */
export function toGlobalXY(model, x, y) {
  inPt.set(x, y);
  return model.toGlobal(inPt, outPt, true);
}
