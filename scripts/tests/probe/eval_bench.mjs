/** 探针：Cubism 求值耗时基准（Node 真引擎链，测 Worker 化的收益上限）。
 * 在 Node 里完整构造 Cubism4InternalModel（core wasm + Framework motion + 物理/姿态），
 * 按帧步进实测两段耗时：
 *   core   = coreModel.update() 裸核求值（形变器全量重建 + 动态旗标复位）——Worker 化后
 *            主线程唯一无法省掉的核成本
 *   full   = internal.update() 完整链（motionManager 曲线求值 + 表情/眨眼/物理/姿态 +
 *            裸核求值）——浏览器「模型」项的主体（不含 GL draw）
 * 结论用法：core+full 两数与 16.7ms（60fps）帧预算对照，core 占比大则 Worker 化只能
 * 搬走小头（结果回传与序列化还有新开销），full 里 motion/物理占比大则 Worker 化收益显著。
 * 物理与姿态从 model3.json 的 FileReferences 磁盘直读构造（CubismPhysics.create /
 * CubismPose.create），与浏览器 factory middleware 同构造入口。
 * 用法: node scripts/tests/probe/eval_bench.mjs [--scan <根目录>] [皮肤目录...] [--frames N] [--warmup N]
 *   --scan 缺省根目录 models/，递归收集含 moc3 的目录；显式目录可与 --scan 叠加。
 */
import fs from "fs";
import path from "path";
import { createEngineModel } from "../helpers/engine.mjs";

const args = process.argv.slice(2);
const pickNum = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const FRAMES = pickNum("--frames", 600);
const WARMUP = pickNum("--warmup", 100);

/** 收集含 moc3 的皮肤目录：显式参数直接算数，--scan 递归到根目录下两层（<角色>/<皮肤id>） */
function collectSkinDirs() {
  const dirs = [];
  const scanIdx = args.indexOf("--scan");
  if (scanIdx >= 0) {
    const root =
      args[scanIdx + 1] && !args[scanIdx + 1].startsWith("--")
        ? args[scanIdx + 1]
        : "models";
    for (const charDir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!charDir.isDirectory()) continue;
      const charPath = path.join(root, charDir.name);
      for (const skinDir of fs.readdirSync(charPath, { withFileTypes: true })) {
        if (!skinDir.isDirectory()) continue;
        const skinPath = path.join(charPath, skinDir.name);
        if (fs.readdirSync(skinPath).some((f) => f.endsWith(".moc3"))) dirs.push(skinPath);
      }
    }
  }
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      // --scan 的值可能也是目录，上面已处理，跳过它的取值位
      if (args[i] === "--scan" || args[i] === "--frames" || args[i] === "--warmup") i++;
      continue;
    }
    if (
      fs.existsSync(args[i]) &&
      fs.readdirSync(args[i]).some((f) => f.endsWith(".moc3")) &&
      !dirs.includes(args[i])
    ) {
      dirs.push(args[i]);
    }
  }
  return dirs;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return { mean, p50: pct(0.5), p95: pct(0.95), max: sorted[sorted.length - 1] };
}

const fmt = (s) =>
  `mean ${s.mean.toFixed(2)} | p50 ${s.p50.toFixed(2)} | p95 ${s.p95.toFixed(2)} | max ${s.max.toFixed(2)} (ms)`;

const results = [];
for (const dir of collectSkinDirs()) {
  const { internal, coreModel, settings } = await createEngineModel(dir);

  // 物理/姿态补装（Node harness 不走 factory middleware，浏览器路径这两层在 update 链内；
  // settings 解析后 FileReferences 已摊平成 physics/pose 字段）
  if (settings.physics) {
    const { CubismPhysics, CubismPose } = await import("pixi-live2d-display/cubism4");
    internal.physics = CubismPhysics.create(
      JSON.parse(fs.readFileSync(path.join(dir, settings.physics), "utf8")),
    );
    if (settings.pose) {
      internal.pose = CubismPose.create(
        JSON.parse(fs.readFileSync(path.join(dir, settings.pose), "utf8")),
      );
    }
  }

  const raw = coreModel.getModel();
  const drawableCount = raw.drawables.count;
  let vertexTotal = 0;
  for (let i = 0; i < drawableCount; i++) vertexTotal += raw.drawables.vertexCounts[i];
  const paramCount = raw.parameters.count;

  // 起播 idle（循环）：组缺失时退回第一组，播完自动重播，保证 full 相位全程有曲线求值
  const groups = Object.keys(settings.motions ?? {});
  const idleGroup = settings.motions?.idle ? "idle" : groups[0];
  let motionOn = false;
  if (idleGroup && settings.motions[idleGroup]?.length) {
    await internal.motionManager.startMotion(idleGroup, 0, 3);
    motionOn = true;
  }

  // 相位 A：裸核求值地板（静态默认姿态，无动作/物理）
  const coreSamples = [];
  for (let i = 0; i < WARMUP; i++) coreModel.update();
  for (let i = 0; i < FRAMES; i++) {
    const t0 = performance.now();
    coreModel.update();
    coreSamples.push(performance.now() - t0);
  }

  // 相位 B：完整链（idle 循环 + 物理 + 姿态），dt 与浏览器 60fps 一致
  const fullSamples = [];
  let elapsed = 0;
  for (let i = 0; i < WARMUP; i++) {
    elapsed += 16.6;
    await internal.update(16.6, elapsed);
  }
  for (let i = 0; i < FRAMES; i++) {
    elapsed += 16.6;
    const t0 = performance.now();
    await internal.update(16.6, elapsed);
    fullSamples.push(performance.now() - t0);
    if (motionOn && internal.motionManager.isFinished()) {
      await internal.motionManager.startMotion(idleGroup, 0, 3);
    }
  }

  const core = stats(coreSamples);
  const full = stats(fullSamples);
  results.push({
    dir: path.basename(path.dirname(dir)) + "/" + path.basename(dir),
    drawableCount,
    vertexTotal,
    paramCount,
    physics: !!internal.physics,
    core,
    full,
  });
  console.log(
    `\n[${results.length}] ${dir}` +
      `\n  drawables=${drawableCount} vertices=${vertexTotal} params=${paramCount} physics=${internal.physics ? "有" : "无"} idle=${motionOn ? idleGroup : "无(仅姿态层)"}` +
      `\n  core: ${fmt(core)}` +
      `\n  full: ${fmt(full)}`,
  );
}

console.log("\n===== 汇总（按 full p50 排序，60fps 帧预算 16.7ms）=====");
for (const r of results.sort((a, b) => a.full.p50 - b.full.p50)) {
  console.log(
    `${r.dir.padEnd(36)} full p50 ${r.full.p50.toFixed(2)}ms（占预算 ${((r.full.p50 / 16.7) * 100).toFixed(0)}%）` +
      ` | core p50 ${r.core.p50.toFixed(2)}ms（裸核占比 ${((r.core.p50 / Math.max(r.full.p50, 0.01)) * 100).toFixed(0)}%）`,
  );
}
