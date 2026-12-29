// 穿脱组件（丝袜/服饰参数机）动作切换保留与瞬切入层回归单测。
import { suite } from "../helpers/suite.mjs";
import { DragOrchestrator } from "../../../src/l2d/dragmachine/orchestrator.js";
import { machineInPlay } from "../../../src/l2d/dragmachine/layers.js";

const { cubismCoreAvailable, loadCubismCore } =
  await import("../helpers/cubism.mjs");
if (!cubismCoreAvailable()) {
  console.log("-- 缺 public/libs/live2dcubismcore.min.js，整支跳过");
  process.exit(0);
}
await loadCubismCore();
const { InteractionRuntime } = await import(
  "../../../src/l2d/interaction/runtime.js"
);

const { eq, check, section, finish } = suite("穿脱组件保留与瞬切入层");

function makeFakeModel(paramDefs) {
  const names = Object.keys(paramDefs);
  const values = names.map((k) => paramDefs[k].val);
  const defaults = names.map((k) => paramDefs[k].def);
  const listeners = new Map();
  const coreModel = {
    getParameterCount: () => names.length,
    getParameterIndex: (id) => names.indexOf(id),
    getParameterDefaultValue: (i) => defaults[i],
    getParameterValueByIndex: (i) => values[i],
    getParameterValueById: (id) => values[names.indexOf(id)] ?? 0,
    setParameterValueByIndex: (i, v) => {
      if (i >= 0) values[i] = v;
    },
    setParameterValueById: (id, v) => {
      const i = names.indexOf(id);
      if (i >= 0) values[i] = v;
    },
  };
  return {
    values,
    internalModel: {
      coreModel,
      settings: { motions: {} },
      motionManager: {
        groups: { idle: "idle" },
        on: (ev, fn) => listeners.set(ev, fn),
      },
    },
  };
}

section("target_focus=1 瞬切穿脱开关正确入层");
{
  const model = makeFakeModel({ TouchSiwa: { val: 0, def: 0 } });
  const orch = new DragOrchestrator(
    model,
    {
      skin_id: 207072,
      entries: [
        {
          id: 1,
          draw_able_name: "TouchDrag22",
          parameter: "TouchSiwa",
          mode: 1,
          start_value: 0,
          range: [0, 1],
          revert: -1,
          action_trigger: { type: 2, target: 1, circle: true, target_focus: 1 },
        },
      ],
    },
    async () => true,
  );
  const m = orch.machines[0];
  eq("未操作前不入层（保持动作泊车位）", machineInPlay(m), false);
  await m.applyTrigger();
  eq("瞬切 target_focus=1 后立即入层", machineInPlay(m), true);
  orch.applyLayer(model.internalModel.coreModel);
  eq("applyLayer 写入穿脱参数=1", model.internalModel.coreModel.getParameterValueById("TouchSiwa"), 1);
  check("layerParamIdxSet 包含 TouchSiwa 下标", orch.layerParamIdxSet().has(0));
}

section("动作起播平滑复位豁免参数机属主参数，重置交互仍全量还原");
{
  // 模拟：TouchSiwa 在 moc 默认=0，待机维持=1（穿丝袜）；TempProp 默认=0，上个动作残留=1
  const model = makeFakeModel({
    TouchSiwa: { val: 1, def: 0 },
    TempProp: { val: 1, def: 0 },
  });
  const orch = new DragOrchestrator(
    model,
    {
      skin_id: 207072,
      entries: [
        {
          id: 1,
          draw_able_name: "TouchDrag22",
          parameter: "TouchSiwa",
          mode: 1,
          start_value: 0,
          offset_y: 100,
          range: [0, 1],
          revert: -1,
        },
      ],
    },
    async () => true,
  );
  const rt = new InteractionRuntime(model, { clips: {} });

  // 普通动作切换（0s 硬切窗口立即检验结果）：传入参数机豁免集
  rt.beginSmoothReset(0, null, orch.layerParamIdxSet());
  eq("穿脱参数 TouchSiwa 保持 1 不消失", model.internalModel.coreModel.getParameterValueById("TouchSiwa"), 1);
  eq("非机器残留道具 TempProp 照常复位回 0", model.internalModel.coreModel.getParameterValueById("TempProp"), 0);

  // 点击「重置交互」（不传豁免集）：全量复位回默认
  rt.beginSmoothReset(0, null);
  eq("重置交互时 TouchSiwa 照常归回默认 0", model.internalModel.coreModel.getParameterValueById("TouchSiwa"), 0);
}

finish();
