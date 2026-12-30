# 测试

## 命令与布局

- 全量单测：`npm test`（node scripts/tests/run_all.mjs）。
- 求值耗时基准：`node scripts/tests/probe/eval_bench.mjs --scan`（Node 真引擎链实测裸核 coreModel.update 与完整 internal.update 每帧毫秒，用途与读法见 docs/test.md 诊断 CLI 节；数字随机器漂移，只读 p50/p95 分布不做断言）。
- 布局：unit/ 单测、probe/ 真引擎探针、helpers/ 公共件、asset/ 测试资产。
- asset/test_engine_motion.mjs 会取 models/ 下第一套带 idle 的皮肤跑真引擎对照——models/ 为空时整支跳过，有真资产即激活。**已知未解**：suweiaitongmeng_3 的 idle16/Param45 在 1.5s+ 引擎恒锁曲线 t=0 值 -0.400（曲线 20s 线性段在推进；非物理目标、数据正常），引擎侧未推进原因待按差分审计排查。

## 排查纪律（全面差分审计先于修复）

症状驱动的逐个修复 = 调查不全面——修一个又冒一个，说明没找到核心。遇到同一条链路上连环出现的问题（如 spine 4.3→4.1 转换链的停格、配件错位、链条乱动），先建**全类别差分审计**把整条链的分歧一次查清，再统一敲定修复：

1. 确定对照基准：解析侧真数据 vs 产物/运行时，语义规则以官方运行时源码为准（如 spine 4.3 SkeletonBinary/BonePose/PathConstraint）；
2. 审计器逐字段对账，产出完整分歧清单（按类别计数 + 样本），不许只查症状涉及的类别；
3. 分歧逐条对照官方语义核实（区分真 bug / 官方默认值差异 / 数值精度差），统一修复；
4. 修复后审计器复跑到 0 分歧，再实机复验。

范本：spine 转换链审计器 scripts/tests/probe/spine_audit.mjs（方法论详述 spine-interaction.md 审计节）。转换层（spineSkel.js / spineBake.js / lua 烘焙）改动后必跑对应审计。

## 编写要求

- 自建动作引擎必须带 fades 表，并覆盖真引擎四处分歧（物理输出 / 结尾淡出 / 混合期 / 一帧延迟），否则结论与真引擎不一致。
- 涉及开关参数的测试：先重建基线，跑一次 noop 自查确认基线干净，再做写入断言。
- 越界值断言须直写核心数组（框架写入口会钳位，见 runtime.md）。
- 二进制格式解析回归用合成字节流逐字段复刻游戏读取器语法，不依赖真实资产（当前 spine 4.3 解析链无独立单测，整链由探针验证，见 spine.md 测试节；新增解析回归时恢复此写法）。
