/** 机器参数图层（游戏 AddParameterValue/ChangeParameterData 的叠加源）：自由函数风格，首参 o = DragOrchestrator 实例（委托接线见 orchestrator.js）。 */

/** 机器入层资格（游戏 liveCom.ignoreReact 聚合的设备可见行为等价形）：机器满足以下之一即"在写"，命中后 layerDirty 会话内保持、复位清——
 * ① 本机参数值位移过（value≠target / 回弹倒计时在走）；② 拖拽按压中（带拖拽量，按住即写）；③ 联动值离开初值（relation 103 开关切换、101/102 拖动跟随）。
 * 与 lua 原文的差异：原文是一口全局 dic（任一机器按压/变体命中即全量应用），设备上因各机器值与存档/泊车位重合而不显形；查看器干净态（机器值=起步值）下照搬会把"点了无关触点 → 其余机器参数被钉到起步值"显形为姿态翻转，故按设备可见语义改为按机器入层：谁的实际值动过谁落笔，其余参数保持动作曲线的泊车位（idle 家族常给机器参数烘常量泊车位，如 nuomandi_2 的 touch_drag9/10 泊在 1，而机器起步值是 0）。 */
export function machineInPlay(m) {
  if (m.layerDirty) return true;
  if (
    m.parameterToStart != null ||
    m.parameterValue !== m.parameterTargetValue ||
    m.parameterValue !== m.startValue ||
    m.parameterTargetValue !== m.startValue ||
    ((m.offsetX || m.offsetY || m.relations.length) && m._active)
  ) {
    m.layerDirty = true;
    return true;
  }
  for (const r of m.relations) {
    if (r.value !== (r.start ?? m.startValue)) {
      m.layerDirty = true;
      return true;
    }
  }
  return false;
}

/** 机器参数图层（游戏 AddParameterValue/ChangeParameterData 的叠加源）：mode 1=Override 直接写机器值、2=Additive 叠加、3=Multiply 相乘；relation 联动参数随后写入（游戏对 enable 的 relation 逐帧 ChangeParameterData，mode 缺省回落机器 mode）。
 * 引擎的 save/loadParameters 会把本层写入滞留到下一帧（见 Cubism4InternalModel.update：save 在 afterMotionUpdate 之后、load 在帧尾），动作曲线没覆盖的 additive/multiply 参数会逐帧累积——游戏端是"每帧先还原参数再叠加"，这里对齐成两阶段：beforeMotionUpdate 先撤掉上帧叠加还原底值，afterMotionUpdate 取（动作求值后的）干净底重新叠加。
 * model3 里没有的参数不入层（游戏 GetCubismParameter nil 时同样不落）。 */
export function layerEntries(o) {
  if (!o._layer) {
    o._layer = [];
    for (const m of o.machines) {
      if (m.hasParam() && m.writesParam()) {
        o._layer.push({
          idx: o.paramIndex(m.parameterName),
          m,
          r: null,
          base: 0,
          additive: m.mode !== 1,
          inited: false,
        });
      }
      for (const r of m.relations) {
        const idx = o.paramIndex(r.name);
        if (idx >= 0) {
          const mode = r.mode ?? m.mode;
          o._layer.push({
            idx,
            m,
            r,
            base: 0,
            additive: mode !== 1,
            inited: false,
          });
        }
      }
    }
  }
  return o._layer;
}

export function layerParamIdxSet(o) {
  if (!o._layerIdxSet) {
    const set = new Set();
    for (const e of layerEntries(o)) {
      if (e.idx >= 0) set.add(e.idx);
    }
    o._layerIdxSet = set;
  }
  return o._layerIdxSet;
}

/** 叠加层阶段一（挂 beforeMotionUpdate）：撤掉上帧叠加，还原动作求值的底（只撤在写机器的加/乘条目） */
export function restoreLayer(o, core) {
  for (const e of layerEntries(o)) {
    if (!e.additive || !e.inited) continue;
    if (e.r && !e.r.enable) continue;
    if (!machineInPlay(e.m)) continue;
    core.setParameterValueByIndex(e.idx, e.base);
  }
}

/** 叠加层阶段二（挂 afterMotionUpdate）：取干净底重新叠加（只写在写机器的条目，其余参数保持动作泊车位） */
export function applyLayer(o, core) {
  for (const e of layerEntries(o)) {
    if (!machineInPlay(e.m)) continue;
    const v = e.r ? e.r.value : e.m.parameterValue;
    if (e.r && !e.r.enable) continue;
    const cur = core.getParameterValueByIndex(e.idx);
    const mode = e.r ? (e.r.mode ?? e.m.mode) : e.m.mode;
    let out;
    if (mode === 2) out = cur + v;
    else if (mode === 3) out = cur * v;
    else out = v;
    core.setParameterValueByIndex(e.idx, out);
    if (e.additive) {
      e.base = cur;
      e.inited = true;
    }
  }
}
