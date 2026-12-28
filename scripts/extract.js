// 碧蓝航线 Live2D 皮肤提取器 CLI：UnityFS bundle -> 标准 Cubism 4 模型。
// 提取核心在 extract/api.js（纯内存，平台无关），本文件只做文件 I/O 与命令行参数。
//
// 用法:
//     node scripts/extract.js <skin_id>
//     node scripts/extract.js <painting 名>
//     node scripts/extract.js <bundle_path> <out_dir>   # 皮肤产物平铺进 out_dir（changeskin 仍归 models/changeskin/）
//
// 可选: --painting <名>  --no-lua（跳过 l2d.json/profile.json 烘焙）
//
// 产物 (out_dir) —— 一次提取即完整模型资源，逆向无需再回头 dump:
//
//     <id>.moc3 / <id>.model3.json / <id>.physics3.json / <id>.char.json
//     <id>.interaction.json   （clips 交互状态数据 + animator 动作编号路由表）
//     <id>.fades.json         Animator 转场时长表（逐 clip 交叉渐变秒数）
//     <id>.defaults.json      参数默认值/min/max（解析自 moc3 二进制）
//     <id>.inventory.json     bundle 全量参考：GameObject 表、全部组件 typetree（CubismMoc._bytes 除外）、AnimationClip 事件与绑定
//     <id>.l2d.json           ship_l2d 交互配置（设备直解烘焙，数据源缺失时跳过）
//     <id>.profile.json       档案页词条按钮清单（character_voice/ship_skin_words 设备直解烘焙，数据源缺失时跳过）
//     textures/texture_XX.png
//     motions/<clip_name>.motion3.json
//
// 原理 (见 docs/azurlane.md):
//     - CubismMoc._bytes 直接是 moc3 二进制
//     - 贴图 Texture2D（ASTC 走 texture2ddecoder-wasm 自补分支）-> PNG
//     - TextAsset *.physics3 为 JSON 原文，但包内这份缺每条设置的 Input.Normalization（游戏运行时物理用
//       CubismPhysicsController._rig 序列化数据，不经这份 JSON）——落盘时按 _rig.SubRigs[i].Normalization
//       逐条注入补齐；非 UTF-8 的 TextAsset 落 .bin 原始字节
//     - Unity AnimationClip (streamed+constant 曲线, CRC32 哈希绑定) -> motion3.json
//     - moc3 默认值：头部 0x40 起是节偏移表，表[51/52/53]=max/min/defaults（详见 extract/l2d/moc3.js）

import { mkdirSync, writeFileSync, statSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import { extractSkin } from "./extract/api.js";
import { encodePng } from "./extract/core/png.js";
import { loadLuaSources } from "./lua/sources.js";
import { readTemplateByPainting } from "./lua/lua.js";
import { toU8 } from "./extract/core/bytes.js";
import { readDependenciesManifest } from "./pull_bundles.js";
import { ensureUnlockVideo } from "./extract/unlockVideo.js";

// 固定路径约定：bundle 由 pull_bundles.js 拉到 .tmp/bundles/<skin_id>，产物按 models/<角色>/<skin_id>/ 归档（scan_models.mjs 按此路径生成清单）
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_DIR = resolve(ROOT, ".tmp", "bundles");
const MODEL_ROOT = resolve(ROOT, "models");

const warn = (msg) => console.log(`[warn] ${msg}`);
const info = (msg) => console.log(msg);
// 管线进度里程碑：stdout 输出 [progress] <0-100> <阶段>，dev server 解析成 job.progress 透传前端进度条
const progress = (pct, label) => info(`[progress] ${pct} ${label}`);

function parseArgs(argv) {
  const args = {
    source: null,
    outDir: null,
    painting: null,
    noLua: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--painting":
        args.painting = argv[++i];
        break;
      case "--no-lua":
        args.noLua = true;
        break;
      default:
        rest.push(a);
    }
  }
  if (!rest.length || rest.length > 2) {
    console.error(
      "用法: node scripts/extract.js <skin_id|painting|bundle路径> [out_dir] [--painting 名] [--no-lua]",
    );
    process.exit(1);
  }
  args.source = rest[0];
  args.outDir = rest[1] ?? null;
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // 只传 skin_id/painting 时 bundle 与输出目录按固定约定推导；传完整路径则沿用旧用法。
  // 主包按条目类型分流：img 条目主包 = <名>_painting（立绘 prefab）；动态条目主包 =
  // <名>（l2d/spine 主包），静态侧由 <名>_painting 存在时的副烘补齐。
  let bundlePath = args.source;
  if (!existsFile(bundlePath)) {
    const prefabPath = join(BUNDLE_DIR, `${args.source}_painting`);
    const mainPath = join(BUNDLE_DIR, args.source);
    bundlePath =
      existsFile(prefabPath) && catalogEntryField(args.source, "img") === true
        ? prefabPath
        : existsFile(mainPath)
          ? mainPath
          : prefabPath;
  }
  if (!existsFile(bundlePath)) {
    console.error(`bundle 不存在: ${bundlePath}`);
    process.exit(1);
  }
  const modelId = basename(bundlePath)
    .replace(/_painting$/, "")
    .replace(/\.[^.]+$/, ""); // 如 fulici_2 / duwei_2（_painting 后缀剥除）
  // 产物根：显式 out_dir 则皮肤产物平铺进该目录，缺省归 models/<角色>/<skin_id>/。
  // changeskin 转场始终归全局共享目录 models/changeskin/<action>/
  const argOutDir = args.outDir ? resolve(args.outDir) : null;
  const outDir = argOutDir ?? join(MODEL_ROOT, charName(modelId), modelId);
  mkdirSync(outDir, { recursive: true });

  const lua = args.noLua ? null : loadLuaSources(ROOT);
  if (!args.noLua && !lua)
    warn(
      "设备直解数据源缺失（scripts64/sharecfgdata），跳过 l2d.json/profile.json",
    );

  const relBundle = bundlePath.startsWith(ROOT)
    ? bundlePath.slice(ROOT.length + 1).replaceAll("\\", "/")
    : bundlePath;

  // 静态立绘散件包（prefab 形态）：贴图包清单来自 catalog 条目的 parts/staticParts
  // （缺 catalog 回退同名 _tex），表情差分包 <名>_face 与档案页背景包可缺
  let paintingParts = null;
  let faceBundleBytes = null;
  let bgBundleBytes = null;
  let partNames = catalogPartNames(modelId);
  // 双形态 alt 侧的静态退化没有 catalog 条目（挂在基底条目 altPaintings 下），
  // 散件清单回退依赖表闭包（painting/<id> 的 painting/ 依赖，与 pull_bundles 同源）
  if (!partNames.length) {
    const deps = (await readDependenciesManifest(join(ROOT, ".tmp"))).get(
      `painting/${modelId}`,
    );
    partNames = (deps ?? [])
      .filter(
        (dep) =>
          dep.startsWith("painting/") &&
          existsFile(join(BUNDLE_DIR, dep.slice(9))),
      )
      .map((dep) => dep.slice(9));
  }
  if (partNames.length) {
    paintingParts = partNames
      .filter((name) => existsFile(join(BUNDLE_DIR, name)))
      .map((name) => ({
        name,
        bytes: toU8(readFileSync(join(BUNDLE_DIR, name))),
      }));
    if (!paintingParts.length) paintingParts = null;
  }
  const facePath = join(BUNDLE_DIR, `${modelId}_face`);
  if (existsFile(facePath)) faceBundleBytes = toU8(readFileSync(facePath));
  let bgName = catalogEntryField(modelId, "bgBundle");
  if (!bgName && lua?.shipSkinTemplate) {
    // alt 侧静态退化无 catalog 条目：bg 名回退模板 bg 字段（star_level_bg_<bg> 同构造）
    try {
      const bg = readTemplateByPainting(lua.shipSkinTemplate, modelId).bg;
      if (bg) bgName = `star_level_bg_${bg}`;
    } catch {}
  }
  if (bgName && existsFile(join(BUNDLE_DIR, bgName)))
    bgBundleBytes = toU8(readFileSync(join(BUNDLE_DIR, bgName)));
  else if (bgName)
    warn(`背景包 ${bgName} 不在本地缓存，静态立绘背景层缺省（重拉该皮肤后重烘）`);

  const resPath = join(BUNDLE_DIR, `${modelId}_res`);
  await extractSkin({
    id: modelId,
    mainBundleBytes: toU8(readFileSync(bundlePath)),
    resBundleBytes: existsFile(resPath) ? toU8(readFileSync(resPath)) : null,
    paintingParts,
    faceBundleBytes,
    bgBundleBytes,
    textureMode: "png",
    lua,
    skinRef: args.painting ?? (isFilePath(args.source) ? modelId : args.source),
    pngEncode: encodePng,
    bundlePath: relBundle,
    sink: (dir, rel, bytes) => {
      // 显式 out_dir：皮肤产物平铺进该目录（旧用法语义）；changeskin 转场始终落
      // models/changeskin/<action>（全局共享目录，不随 out_dir 变）
      const dest =
        argOutDir && !dir.startsWith("changeskin/")
          ? join(argOutDir, rel)
          : join(MODEL_ROOT, dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    },
    onProgress: progress,
    warn,
    info,
  });

  // 带静态退化的动态皮肤：静态侧随主形态一次产出（<名>_painting prefab 存在且主包
  // 不是它时副烘一次，产物落同一目录，scanModels 识别为 staticUrl 备用形态）
  const paintingPrefabPath = join(BUNDLE_DIR, `${modelId}_painting`);
  if (existsFile(paintingPrefabPath) && !sameFile(bundlePath, paintingPrefabPath)) {
    info(`静态退化副烘: ${modelId}`);
    await extractSkin({
      id: modelId,
      mainBundleBytes: toU8(readFileSync(paintingPrefabPath)),
      paintingParts,
      faceBundleBytes,
      bgBundleBytes,
      textureMode: "png",
      lua,
      skinRef: modelId,
      pngEncode: encodePng,
      sink: (dir, rel, bytes) => {
        const dest =
          argOutDir && !dir.startsWith("changeskin/")
            ? join(argOutDir, rel)
            : join(MODEL_ROOT, dir, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, bytes);
      },
      onProgress: progress,
      warn,
      info,
    });
  }

  // 解锁动画（档案词条带 unlock = 获取词条）：profile.json 在盘即按词条驱动，
  // cpk -> <painting>.video.mp4 落皮肤目录（缺设备/缺包只警告，词条点击降级 no-op）
  const profilePath = join(outDir, `${modelId}.profile.json`);
  if (existsFile(profilePath)) {
    try {
      const profile = JSON.parse(readFileSync(profilePath, "utf8"));
      if (profile.entries?.some((e) => e.key === "unlock")) {
        ensureUnlockVideo({
          outDir,
          modelId,
          painting: profile.painting,
          skinId: profile.skin_id,
        });
      }
    } catch (e) {
      warn(`解锁视频烘焙失败，已跳过: ${e.message}`);
    }
  }
}

function sameFile(a, b) {
  return resolve(a) === resolve(b);
}

// 模型 id -> 角色目录名：fulici_2 -> fulici，shengluyisi_2 -> shengluyisi
function charName(modelId) {
  return modelId.replace(/_\d+$/, "");
}

// catalog 条目的立绘散件包清单（img 条目 parts / 动态皮肤 staticParts）；catalog 缺失回退空表
function catalogPartNames(painting) {
  try {
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "public", "catalog.json"), "utf8"),
    );
    const entry = catalog.entries?.find((e) => e.painting === painting);
    const parts = entry?.parts ?? entry?.staticParts;
    return Array.isArray(parts) ? parts : [];
  } catch {
    return [];
  }
}

// catalog 条目任意字段读取（bgBundle 等）；缺条目返回 null
function catalogEntryField(painting, field) {
  try {
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "public", "catalog.json"), "utf8"),
    );
    return (
      catalog.entries?.find((e) => e.painting === painting)?.[field] ?? null
    );
  } catch {
    return null;
  }
}

function existsFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isFilePath(p) {
  return existsFile(p);
}

function basename(p) {
  const norm = p.replaceAll("\\", "/");
  return norm.slice(norm.lastIndexOf("/") + 1);
}

main();
