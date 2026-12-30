// 纯内存提取入口：bundle 字节进，产物经 sink 出，Node CLI 与 WebView 编排层共同消费。
// 本模块平台无关（不 import node:fs）；文件读写由调用方注入：
//   - CLI（scripts/extract.js）：sink 落盘到 models/，pngEncode 走 png.js
//   - 移动端：sink 进内存 FileStore + cacheDir，textureMode "astc" 直通压缩纹理
//
// sink(dir, relPath, bytes)：dir 是产物目录（"fulici/fulici_2" 或 "changeskin/<action>"），
// relPath 相对 dir（如 "textures/texture_00.png"、"motions/idle.motion3.json"）；
// bytes 是 Uint8Array（JSON 一律 UTF-8 编码）。
// 返回 meta：{ type, dir, ...产物摘要 }，dir 供调用方定位输出目录。
// L2D 分支实现在 l2d/extract.js，spine 取景几何在 spine/geometry.js。

import { loadBundleFromBytes } from "./core/bundle.js";
import { toU8, jsonBytes } from "./core/bytes.js";
import {
  isAstcFormat,
  decodeAstcRgba,
  readAstcRaw,
  packAstcTexture,
} from "./core/texture.js";
import { readTemplateByPainting } from "../lua/lua.js";
import { readNameCodes, resolveNamecode } from "../lua/nameCode.js";
import { extractL2d } from "./l2d/extract.js";
import {
  isImageBundle,
  isImagePrefab,
  bakeImage,
  bakeImageFromPrefab,
} from "./image/bake.js";
import { isSpineBundle, bakeSpine } from "./spine/bake.js";
import { bakeSpineExpression, bakeSpineProfile } from "./spine/expression.js";
import { bakePlainProfileFromSources } from "./l2d/profileBake.js";

// 模型 id -> 角色目录名：fulici_2 -> fulici，shengluyisi_2 -> shengluyisi
function charName(modelId) {
  return modelId.replace(/_\d+$/, "");
}

// 贴图产物编码钩子：ASTC 按纹理模式分流（png=解码成 PNG 字节 / astc=原始块直通），
// 非 ASTC 交给 unityfs-js 的导出管线（浏览器兼容）。返回 { name, bytes }。
function makeEmitImage(textureMode, pngEncode) {
  return async (info, bundle) => {
    const tex = info.object;
    if (isAstcFormat(tex.textureFormat)) {
      if (textureMode === "astc") {
        // 保留 Unity 原始自底向上块序（flip=false），避免块行倒排而块内未翻造成锯齿；
        // 渲染端按 ASTCBIN flags 在着色器或 GPU blit 阶段精确翻转 Y
        const raw = readAstcRaw(tex, bundle.manager, { flip: false });
        return { name: `${info.name}.astc`, bytes: packAstcTexture(raw) };
      }
      if (!pngEncode)
        throw new Error(
          "textureMode png 需要 pngEncode 编码器（Node CLI 注入）",
        );
      const { width, height, rgba } = await decodeAstcRgba(tex, bundle.manager);
      return {
        name: `${info.name}.png`,
        bytes: await pngEncode(rgba, width, height),
      };
    }
    return {
      name: `${info.name}.png`,
      bytes: toU8(
        (await bundle.manager.exportFile(info, { type: "uint8Array" })).data
          .raw,
      ),
    };
  };
}

// 皮肤显示名：模板文本查 painting（bundle 名全小写），查不到回退空串由各烘焙层回退 painting 名；
// {namecode:N} 占位符按 name_code 设备直解文本代换（共用模板皮肤的名字字段），缺表保留原样
function displayNameFromTemplate(lua, modelId) {
  const templateText = lua?.shipSkinTemplate;
  if (!templateText) return "";
  try {
    return resolveNamecode(
      readTemplateByPainting(templateText, modelId).name,
      readNameCodes(lua?.nameCode ?? null),
    );
  } catch {
    return "";
  }
}

// 立绘偏移（模板 live2d_offset 前两位）的烘焙链已移除：查看器静态立绘刻意居中显示
// （用户要求，与游戏内偏移定位不同），缩放档仍取根摆位 scale 对齐游戏画幅

/**
 * 提取一个皮肤（L2D / ani spine / 纯静态立绘 / changeskin 转场四类自动分流）。
 * @param {object} opts
 *   id                皮肤 bundle 名（如 fulici_2；changeskin 转场即 action 名如 jianwu3c）
 *   mainBundleBytes   主 bundle 字节（精确大小 Uint8Array）
 *   resBundleBytes    spine 皮肤的 <id>_res 字节；无则按 changeskin 判定分支或抛缺资源对
 *   textureMode       "png"（默认，CLI，ASTC 解码成 PNG）| "astc"（移动端，原始块直通）
 *   lua               { shipL2d, shipSkinTemplate, mainuiShift, spineDragConst, spineExpression, spineExpressionEx, characterVoice, skinWords, skinWordsExtra } 文本；null 跳过 l2d.json/profile.json/expression（基础模型不受影响）
 *   skinRef           l2d.json 烘焙的皮肤引用（id 或 painting 名，缺省用 id）
 *   includeInventory  是否产出 <id>.inventory.json（逆向参考，移动端传 false）
 *   bundlePath        inventory.json 的 bundle 标注（来源路径记录，CLI 传相对路径）
 *   pngEncode         (rgba, width, height) => Uint8Array|Promise<Uint8Array>，textureMode png 时必填（Node 同步注入 / 浏览器异步注入）
 *   paintingParts     静态立绘散件包 [{name, bytes}]（prefab 依赖闭包的 <名>_tex 贴图包）；立绘 prefab 形态必填
 *   faceBundleBytes   静态立绘的表情差分包 paintingface/<名> 字节；缺省无表情层
 *   bgBundleBytes     静态立绘的档案页背景包 bg/star_level_bg_<bg> 字节；缺省无背景层
 *   sink              (dir, relPath, bytes) => void|Promise，dir 为产物目录、relPath 相对 dir
 *   onProgress        (pct: 0-100, label: string) => void
 *   warn / info       告警与摘要日志（CLI 注入 console 封装）
 * @returns meta { type: "l2d"|"spine"|"image"|"changeskin", dir, ...产物摘要 }
 */
export async function extractSkin(opts) {
  const {
    id,
    mainBundleBytes,
    resBundleBytes = null,
    textureMode = "png",
    lua = null,
    skinRef = id,
    includeInventory = true,
    bundlePath = null,
    pngEncode = null,
    paintingParts = null,
    faceBundleBytes = null,
    bgBundleBytes = null,
    sink,
    onProgress = () => {},
    warn = () => {},
    info = () => {},
  } = opts;

  const bundle = await loadBundleFromBytes(mainBundleBytes);
  const emitImage = makeEmitImage(textureMode, pngEncode);
  // spine 档案页词条清单（<id>.profile.json，游戏 voice_name 标签）：character_voice
  // 数据源缺失/模板无该 painting/词条全被滤掉时跳过（面板回退内置类别清单）
  const emitSpineProfile = async (dir) => {
    if (!lua?.characterVoice) return;
    try {
      const profile = bakeSpineProfile({
        characterVoiceText: lua.characterVoice,
        templateText: lua.shipSkinTemplate,
        wordsText: lua.skinWords,
        wordsExtraText: lua.skinWordsExtra,
        painting: id,
      });
      if (!profile?.entries?.length) return;
      sink(dir, `${id}.profile.json`, jsonBytes(profile, null, 2));
      info(
        `  profile: ${dir}/${id}.profile.json（${profile.entries.length} 词条按钮）`,
      );
    } catch (e) {
      warn(`spine profile.json 烘焙失败，已跳过: ${e.message}`);
    }
  };

  // 静态立绘档案页词条清单（<id>.profile.plain.json，游戏档案页非 L2D 全量白名单滤网
  // —— ShipWordHelper.GetCVList 只滤 unlock_condition[1] < 0 与 touch2 屏蔽）：
  // 静态形态无可播动作，词条仅展示（点击 no-op，游戏静态查看同款）；数据源缺失跳过
  const emitImageProfile = (dir) => {
    if (!lua?.characterVoice || !lua?.skinWords) return;
    try {
      const profile = bakePlainProfileFromSources(lua, id);
      if (!profile?.entries?.length) return;
      sink(dir, `${id}.profile.plain.json`, jsonBytes(profile, null, 2));
      info(
        `  profile: ${dir}/${id}.profile.plain.json（${profile.entries.length} 词条按钮）`,
      );
    } catch (e) {
      warn(`静态 profile.plain.json 烘焙失败，已跳过: ${e.message}`);
    }
  };

  // --- Ani（spine）皮肤分支：主 bundle 只有 SkeletonGraphic 预制体，骨架数据在 <painting>_res
  if (isSpineBundle(bundle)) {
    // spine/changeskin 贴图固定 png：atlas 页名由 .png 键承载（spineBake 的 texDims 与
    // atlas 文本），astc 直通需页名改写（注入层工作，未落地）；ASTC 页在此走 wasm 解码
    const spineEmitImage =
      textureMode === "astc" ? makeEmitImage("png", pngEncode) : emitImage;
    // changeskin 换装转场 prefab（ship_skin_template 的 change_skin.action 指名，如 jianwu3c）：
    // 骨架/图集/贴图全部内嵌主 bundle，无 _res 依赖对。烘到全局共享目录 changeskin/<action>/
    // 主包自包含判定：内嵌 .skel TextAsset = 骨架/图集/贴图全部并入主包（changeskin
    // 转场与 9.8 重导出后的 spine 皮肤同为此结构）。此时主包是骨架权威——本地残留的
    // 旧结构 _res（设备索引已无此文件）不得再喂进解析链，否则旧格式毒化烘焙。
    const embeddedSkel = bundle
      .byClass("TextAsset")
      .some((t) => t.name.endsWith(".skel"));
    if (!resBundleBytes) {
      if (!embeddedSkel) {
        throw new Error(`缺少 ${id}_res（spine 骨架资源对）`);
      }
      const dir = `changeskin/${id}`;
      const meta = await bakeSpine(id, bundle, bundle, id, {
        sink: (rel, bytes) => sink(dir, rel, bytes),
        emitImage: spineEmitImage,
        onProgress,
      });
      onProgress(100, "完成");
      info(
        `换装转场烘焙完成: ${id}（${meta.variants.length} 个骨架变体）-> ${dir}`,
      );
      return { type: "changeskin", dir, meta };
    }
    if (embeddedSkel) {
      // spine 皮肤新结构（9.8）：主包自包含，本地残留 _res 忽略（拉取链已按设备索引清理）
      const dir = `${charName(id)}/${id}`;
      const meta = await bakeSpine(
        id,
        bundle,
        bundle,
        displayNameFromTemplate(lua, id),
        {
          sink: (rel, bytes) => sink(dir, rel, bytes),
          emitImage,
          onProgress,
          dragConst: lua?.spineDragConst ?? null,
          expression: bakeSpineExpression({
            baseText: lua?.spineExpression ?? null,
            exText: lua?.spineExpressionEx ?? null,
            templateText: lua?.shipSkinTemplate ?? null,
            wordsText: lua?.skinWords ?? null,
            wordsExtraText: lua?.skinWordsExtra ?? null,
            painting: id,
          }),
        },
      );
      await emitSpineProfile(dir);
      onProgress(100, "完成");
      info(
        `spine 皮肤烘焙完成: ${meta.name}（${meta.variants.length} 个骨架变体）-> ${dir}`,
      );
      return { type: "spine", dir, meta };
    }
    const dir = `${charName(id)}/${id}`;
    const resBundle = await loadBundleFromBytes(resBundleBytes);
    const meta = await bakeSpine(
      id,
      bundle,
      resBundle,
      displayNameFromTemplate(lua, id),
      {
        sink: (rel, bytes) => sink(dir, rel, bytes),
        emitImage: spineEmitImage,
        onProgress,
        // spinepaintingconst 设备直解的 ship_drag_datas 表（拖拽交互配置源）；缺数据源传 null，产物无 dragData 字段
        dragConst: lua?.spineDragConst ?? null,
        // ship_skin_expression(+_ex) 烘焙产物（表情差分映射）；缺数据源传 null，无表情层
        expression: bakeSpineExpression({
          baseText: lua?.spineExpression ?? null,
          exText: lua?.spineExpressionEx ?? null,
          templateText: lua?.shipSkinTemplate ?? null,
          wordsText: lua?.skinWords ?? null,
          wordsExtraText: lua?.skinWordsExtra ?? null,
          painting: id,
        }),
      },
    );
    await emitSpineProfile(dir);
    onProgress(100, "完成");
    info(
      `spine 皮肤烘焙完成: ${meta.name}（${meta.variants.length} 个骨架变体）-> ${dir}`,
    );
    return { type: "spine", dir, meta };
  }

  // --- 纯静态立绘分支（散件拼装形态）：主包是 prefab（MeshImage 层级），贴图在
  // paintingParts 依赖闭包（<名>_tex/<名>_rw_tex/...），表情差分在 paintingface/<名>
  if (isImagePrefab(bundle)) {
    if (!paintingParts?.length)
      throw new Error(`缺少立绘贴图包（${id}_tex 等，随 prefab 依赖闭包拉取）`);
    const partBundles = [];
    for (const part of paintingParts)
      partBundles.push({
        name: part.name,
        bundle: await loadBundleFromBytes(part.bytes),
      });
    const faceBundle = faceBundleBytes
      ? await loadBundleFromBytes(faceBundleBytes)
      : null;
    const bgBundle = bgBundleBytes
      ? await loadBundleFromBytes(bgBundleBytes)
      : null;
    const dir = `${charName(id)}/${id}`;
    const meta = await bakeImageFromPrefab(
      id,
      bundle,
      partBundles,
      faceBundle,
      bgBundle,
      displayNameFromTemplate(lua, id),
      {
        sink: (rel, bytes) => sink(dir, rel, bytes),
        pngEncode,
        onProgress,
        info,
        warn,
        // ship_skin_expression 表情映射（词条类别 → 脸名）：静态形态词条点击换脸的数据源
        expression:
          bakeSpineExpression({
            baseText: lua?.spineExpression ?? null,
            painting: id,
          })?.kinds ?? null,
      },
    );
    info(`静态立绘烘焙完成: ${meta.name} -> ${dir}`);
    emitImageProfile(dir);
    return { type: "image", dir, meta };
  }

  // --- 纯静态立绘分支（直出形态）：painting/<名>_tex bundle（整张贴图的 Sprite，无骨架无动作）
  if (isImageBundle(bundle)) {
    const dir = `${charName(id)}/${id}`;
    const meta = await bakeImage(
      id,
      bundle,
      displayNameFromTemplate(lua, id),
      {
        sink: (rel, bytes) => sink(dir, rel, bytes),
        emitImage,
        pngEncode,
        onProgress,
        info,
      },
    );
    info(`静态立绘烘焙完成: ${meta.name} -> ${dir}`);
    emitImageProfile(dir);
    return { type: "image", dir, meta };
  }

  // --- L2D 分支
  const dir = `${charName(id)}/${id}`;
  const meta = await extractL2d({
    id,
    bundle,
    dir,
    emit: (rel, bytes) => sink(dir, rel, bytes),
    emitImage,
    textureMode,
    lua,
    skinRef,
    includeInventory,
    bundlePath,
    onProgress,
    warn,
    info,
  });
  return { type: "l2d", dir, ...meta };
}
