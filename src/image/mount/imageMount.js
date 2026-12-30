/**
 * 纯静态立绘挂载：painting/<名>_tex 烘焙产物（<名>.image.json 元数据 + 贴图 PNG）按
 * Sprite 直接上台。取景两轨：烘焙 frame（游戏档案页根摆位）在场走摆位映射，历史产物
 * 退回 contain 拟合；bgFile 背景独立垫底（staticBg 同款）。除表情层（脸槽循环 +
 * 词条换脸）外无交互无动作：ctx.runtime/orch/l2dOffset 保持 null，spine 侧钩子
 * （_spineTrigger/_spineTransition/_spinePlay/spineInteract）一并清空；手势层
 * meshHitTest 未登记即旁路，触区交互不存在。取景经 ctx._imageFit
 * （camera.js 的 image 分支消费），换挂收旧与销毁时序沿用 spine 链的帧杀手纪律。
 */
import { Loader, MIPMAP_MODES, Sprite } from "pixi.js";
import { fetchJson, fetchJsonStrict, modelDir } from "../../platform/assets.js";
import {
  applyTextureQuality,
  getQuality,
} from "../../stage/stageQuality.js";
import { waitRevealGate } from "../../stage/reveal.js";

export async function mountImageModel(ctx, url) {
  ctx._mounting = true;
  try {
    await mountImageInner(ctx, url);
  } catch (err) {
    console.error("[image] 立绘挂载失败", err);
    ctx.status.value = `加载失败:${err?.message ?? err}`;
  } finally {
    ctx._mounting = false;
  }
}

async function mountImageInner(ctx, url) {
  const seq = (ctx._mountSeq = (ctx._mountSeq ?? 0) + 1);
  const app = ctx.app;
  // 令牌过期含舞台销毁：快速切皮肤会重建舞台组件（旧 app.destroy 置空 stage），
  // 旧挂载的 await 醒来必须随之丢弃，否则往已销毁的 app 上 addChild 崩帧
  const stale = () => seq !== ctx._mountSeq || ctx.app !== app;
  // 上一张立绘的指针监听随换挂收掉（face 点击循环的 DOM 侧清理）
  ctx._imageCleanup?.();
  ctx._imageCleanup = null;
  // 上一张背景垫底随换挂收掉（staticBg 独立层，随新旧模型同帧纪律销毁）
  const oldBg = ctx._imageBg;
  ctx._imageBg = null;
  // 形态切换的换入组对静态立绘无意义（无换入动画），直接丢弃避免泄漏进下一次挂载
  ctx._entryGroup = null;
  // 形态切换并行加载期（_revealHold）旧模型仍在台上，不叠"加载模型…"文字
  if (!ctx._revealHold) ctx.status.value = "加载模型…";
  ctx.hintsCtl.destroy();
  ctx._spineCanvas = null;

  // 元数据：{ type:"image", name, file, width, height, frames?, frame?, paintOffset?, bgFile?, ... }（bake.js 产物）
  const meta = await fetchJsonStrict(url);
  if (stale()) return;
  ctx._spineMeta = null;
  ctx._spineUrl = null;
  const base = modelDir(url);

  const [texture, bgTexture] = await Promise.all([
    loadTexture(base + meta.file).catch((err) => {
      err.message = `立绘贴图加载失败: ${err.message}`;
      throw err;
    }),
    // 背景垫底可缺（历史产物无 bgFile）：缺省 null，取景退回 contain
    meta.bgFile ? loadTexture(base + meta.bgFile).catch(() => null) : null,
  ]);
  if (stale()) {
    texture.destroy(true);
    bgTexture?.destroy(true);
    return;
  }

  const model = new Sprite(texture);
  model.anchor.set(0.5, 0.5);
  // 背景垫底（游戏 staticBg 同款）：模型换挂后插到模型底下，尺寸随取景走
  if (bgTexture) {
    const bg = new Sprite(bgTexture);
    bg.anchor.set(0.5, 0.5);
    ctx._imageBg = bg;
  }

  // 形态切换的揭幕闸门：立绘无加载后置装配，闸门放行即上台；放行失败（换挂丢弃）
  // 连背景垫底一并回收
  if (
    !(await waitRevealGate(ctx, app, model, stale, {
      getTex: () => [texture],
      discard: (m) => m.destroy(true),
    }))
  ) {
    ctx._imageBg?.destroy({ children: true, texture: true });
    ctx._imageBg = null;
    return;
  }

  // 收旧换新与旧交互状态：必须与 destroy 同帧（帧杀手纪律，见 spine 链同段）
  ctx.runtime = null;
  ctx.orch = null;
  ctx.l2dOffset = null;
  ctx.spineInteract?.dispose?.();
  ctx.spineInteract = null;
  ctx._spineTrigger = null;
  ctx._spineTransition = null;
  ctx._spinePlay = null;
  ctx._imageMeta = meta;
  const oldModel = ctx.model;
  ctx.model = model;
  if (oldModel) {
    // 先摘离后销毁；销毁（GPU 资源释放有开销）推迟一帧，转场播放中的换挂不被顿帧
    app.stage.removeChild(oldModel);
    requestAnimationFrame(() => {
      try {
        if (!oldModel.destroyed) oldModel.destroy({ children: true });
      } catch (err) {
        console.error("[image] 旧模型销毁失败", err);
      }
    });
  }
  if (oldBg) {
    app.stage.removeChild(oldBg);
    requestAnimationFrame(() => {
      try {
        oldBg.destroy({ children: true, texture: true });
      } catch (err) {
        console.error("[image] 旧背景销毁失败", err);
      }
    });
  }
  app.stage.addChild(model);
  if (ctx._imageBg) {
    // 插到模型正下方（staticBg 在立绘之下，同屏其他覆盖层不受影响）
    app.stage.addChildAt(ctx._imageBg, app.stage.getChildIndex(model));
  }

  ctx.status.value = "";
  fitImage(ctx);
  requestAnimationFrame(() => {
    if (stale()) return;
    fitImage(ctx);
  });
  ctx.currentMotion.value = "";
  // 尺寸变化重取景：走 camera.fitModel 的 image 分支（见 camera.js）
  ctx._imageFit = () => fitImage(ctx);
  // 表情差分（paintingface 烘焙产物）：face 槽位上叠表情图，点击槽位循环切换
  if (meta.faces?.length && meta.faceSlot) {
    await installFaceCycle(ctx, app, model, meta, base, stale);
  }
  // 档案页词条清单（<id>.profile.plain.json，非 L2D 全量白名单滤网的静态版）：静态形态
  // 无可播动作，词条仅展示（点击 no-op，游戏静态查看同款）；未烘焙时面板回退空清单
  const idName = url
    .split("/")
    .pop()
    .replace(/\.image\.json$/, "");
  let profileEntries = null;
  try {
    profileEntries =
      (await fetchJson(`${base}${idName}.profile.plain.json`))?.entries ?? null;
  } catch {}
  if (stale()) return;
  ctx.emit("motions", [], profileEntries);
}

/** 贴图加载（立绘主图 / 背景垫底 / 表情差分共用；单发 Loader，URL 即缓存键） */
function loadTexture(url) {
  return new Promise((resolve, reject) => {
    const loader = new Loader();
    loader.add(url, url);
    loader.load((ldr, res) => {
      const t = res[url]?.texture;
      if (t) {
        // 画质档位在此统一应用：立绘本体/背景垫底/表情差分脸图全部经本函数加载
        applyTextureQuality(t.baseTexture, getQuality(), { mipmapModes: MIPMAP_MODES });
        resolve(t);
      } else {
        reject(res[url]?.error ?? new Error("贴图加载失败"));
      }
    });
    loader.onError.add((err) => reject(err));
  });
}

/**
 * 表情差分层（游戏 MainMeshImagePainting.UpdateExpression / ShipExpressionHelper 同语义）：
 * 脸图按槽位对位叠进立绘（子节点随模型缩放）。默认脸 = 烘焙合成里自带的那张（不叠覆盖层，
 * game 对空表情 setActive(false) 同款）；脸槽点击循环 默认 → 1..N → 默认；词条点击换脸
 * （meta.expressions，ship_skin_expression 表的 词条类别 → 脸名 映射，缺脸名回默认）。
 */
async function installFaceCycle(ctx, app, model, meta, base, stale) {
  const faces = meta.faces;
  const slot = meta.faceSlot;
  const textures = await Promise.all(
    faces.map((face) => loadTexture(base + face.file)),
  );
  if (stale()) return;
  const overlay = new Sprite(textures[0]);
  overlay.anchor.set(0, 0);
  model.addChild(overlay);
  // -1 = 默认脸（不叠覆盖层）；其余为 faces 下标
  let faceIndex = -1;
  const applyFace = (index) => {
    if (index < 0) {
      overlay.visible = false;
      return;
    }
    const face = faces[index];
    overlay.visible = true;
    overlay.texture = textures[index];
    // 烘焙像素坐标（top-down）-> 模型本地坐标（anchor 0.5 中心原点，y 向下同向）；
    // 尺寸落槽位矩形（游戏 setImageSprite 同款：脸贴图拉伸进 face 子节点矩形）
    overlay.position.set(face.x - meta.width / 2, face.y - meta.height / 2);
    overlay.width = face.w;
    overlay.height = face.h;
  };
  applyFace(faceIndex);
  const setFaceByWord = (kind) => {
    if (!kind) return false;
    const name = meta.expressions?.[kind] ?? meta.expressions?.[kind.replace(/_ex$/, "")];
    if (!name) return false;
    const index = faces.findIndex((f) => f.file === `faces/${name}.png`);
    if (index < 0) return false;
    faceIndex = index;
    applyFace(faceIndex);
    return true;
  };
  // 词条点击换脸（Stage.play 的 image 链分派；静态立绘无可播动作，词条只落表情）
  ctx._imagePlay = (group) => setFaceByWord(group);
  const onPointerDown = (e) => {
    if (ctx.model !== model) return;
    const rect = app.view.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    // 视口坐标 -> 模型本地像素（contain 拟合：scale 均一，position 为画布中心）
    const lx = (px - model.position.x) / model.scale.x + meta.width / 2;
    const ly = (py - model.position.y) / model.scale.y + meta.height / 2;
    if (
      lx < slot.x ||
      lx >= slot.x + slot.w ||
      ly < slot.y ||
      ly >= slot.y + slot.h
    )
      return;
    // 循环 默认 → 1..N → 默认
    faceIndex = faceIndex + 1 >= faces.length ? -1 : faceIndex + 1;
    applyFace(faceIndex);
  };
  app.view.addEventListener("pointerdown", onPointerDown);
  ctx._imageCleanup = () => {
    app.view.removeEventListener("pointerdown", onPointerDown);
    ctx._imagePlay = null;
  };
}

/**
 * 立绘取景两档（缩放档对齐游戏、位置刻意居中——用户要求，不照搬游戏偏移）：
 * 1. 根摆位缩放（meta.frame）：scale = 视口高/REF_H × 根摆位 scale（REF_H = 1100，
 *    用户定档：L2D 基底静态立绘 ~120% 视口高，刻意大于满高，个性化走 HUD 注入微调）；
 *    位置 = 根 pivot 点落视口中心：游戏容器按根 RectTransform pivot 定位立绘（offset
 *    另计），pivot 是作者钦定的取景锚点（全 prefab 恒 (0.49, 0.67) = 胸位）；大画布
 *    皮肤（背景机械远超人物，如 nuomandi 画布 4×视口高）按画布几何中心锚定会框到
 *    人物以外的区域，按 pivot 锚定才与游戏取景同框；
 * 2. contain 拟合（无摆位数据的历史产物）。
 * zoom/offX/offY 同 camera.fitModel 语义叠加。
 */
const REF_H = 1100;
function fitImage(ctx) {
  const model = ctx.model;
  const app = ctx.app;
  const meta = ctx._imageMeta;
  if (!model || !app || !meta?.width || !meta?.height) return;
  const viewW = app.screen.width;
  const viewH = app.screen.height;
  const zoom = ctx.userView?.zoom ?? 1;
  const offX = (ctx.userView?.offX ?? 0) * viewW;
  const offY = (ctx.userView?.offY ?? 0) * viewH;
  if (meta.frame) {
    const scale = (viewH / REF_H) * meta.frame.scale * zoom;
    model.scale.set(scale);
    // pivot 点在画布中心系的偏移（y-down：pivot 在纵轴 1−pivotY 处，高于中心为正）
    model.position.set(
      viewW / 2 + (0.5 - meta.frame.pivotX) * meta.width * scale + offX,
      viewH / 2 + (meta.frame.pivotY - 0.5) * meta.height * scale + offY,
    );
  } else {
    const scale =
      Math.min(viewW / meta.width, viewH / meta.height) * ctx.fill() * zoom;
    model.scale.set(scale);
    model.position.set(viewW / 2 + offX, viewH / 2 + offY);
  }
  // 背景垫底恒 cover 铺满视口居中（staticBg 独立层语义：不吃注入的 zoom/偏移，
  // 注入只作用于立绘本体；max = 等比 cover 裁溢出，不拉伸变形）
  const bg = ctx._imageBg;
  if (bg?.texture) {
    bg.scale.set(
      Math.max(viewW / bg.texture.width, viewH / bg.texture.height),
    );
    bg.position.set(viewW / 2, viewH / 2);
  }
}
