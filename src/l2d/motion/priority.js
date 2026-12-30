/** 动作播放优先级档位：值与 pixi-live2d-display 的 MotionPriority 枚举逐一对齐
 * （NONE=0 < IDLE=1 < NORMAL=2 < FORCE=3）。单独成模块让动作路由层（actions/runtime）
 * 不必静态导入 L2D 库——库整体留在挂载链的异步 chunk，主包（目录页首载）不含它。 */

export const MotionPriority = /** @type {const} */ ({
  NONE: 0,
  IDLE: 1,
  NORMAL: 2,
  FORCE: 3,
});
