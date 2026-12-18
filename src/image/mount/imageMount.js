/**
 * 纯静态立绘挂载：painting/<名>_tex 烘焙产物（<名>.image.json 元数据 + 贴图 PNG）按
 * Sprite 直接上台，contain 拟合取景。无交互无动作：ctx.runtime/orch/l2dOffset 保持
 * null，spine 侧钩子（_spineTrigger/_spineTransition/_spinePlay/spineInteract）一并清空；
 * 手势层 meshHitTest 未登记即旁路，触区交互不存在。取景经 ctx._imageFit
 * （camera.js 的 image 分支消费），换挂收旧与销毁时序沿用 spine 链的帧杀手纪律。
 */
import { Loader, Sprite } from "pixi.js";
import { fetchJson, fetchJsonStrict, modelDir } from "../../platform/assets.js";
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
  // 形态切换的换入组对静态立绘无意义（无换入动画），直接丢弃避免泄漏进下一次挂载
  ctx._entryGroup = null;
  // 形态切换并行加载期（_revealHold）旧模型仍在台上，不叠"加载模型…"文字
  if (!ctx._revealHold) ctx.status.value = "加载模型…";
  ctx.hintsCtl.destroy();
  ctx._spineCanvas = null;

  // 元数据：{ type:"image", name, file, width, height }（imageBake.js 产物）
  const meta = await fetchJsonStrict(url);
  if (stale()) return;
  ctx._spineMeta = null;
  ctx._spineUrl = null;
  const base = modelDir(url);

  const texture = await new Promise((resolve, reject) => {
    const loader = new Loader();
    loader.add(base + meta.file, base + meta.file);
    loader.load((loaderRef, resources) => {
      const res = resources[base + meta.file];
      if (!res?.texture)
        return reject(res?.error ?? new Error("立绘贴图加载失败"));
      resolve(res.texture);
    });
    loader.onError.add((err) => reject(err));
  });
  if (stale()) {
    texture.destroy(true);
    return;
  }

  const model = new Sprite(texture);
  model.anchor.set(0.5, 0.5);

  // 形态切换的揭幕闸门：立绘无加载后置装配，闸门放行即上台
  if (
    !(await waitRevealGate(ctx, app, model, stale, {
      getTex: () => [texture],
      discard: (m) => m.destroy(true),
    }))
  )
    return;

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
  app.stage.addChild(model);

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

/** 表情差分层：脸图按槽位对位叠进立绘（子节点随模型缩放），点击槽位循环 faces。 */
async function installFaceCycle(ctx, app, model, meta, base, stale) {
  const faces = meta.faces;
  const slot = meta.faceSlot;
  const textures = await Promise.all(
    faces.map(
      (face) =>
        new Promise((resolve, reject) => {
          const loader = new Loader();
          loader.add(base + face.file, base + face.file);
          loader.load((ldr, res) => {
            const t = res[base + face.file]?.texture;
            t
              ? resolve(t)
              : reject(
                  res[base + face.file]?.error ?? new Error("表情图加载失败"),
                );
          });
          loader.onError.add((err) => reject(err));
        }),
    ),
  );
  if (stale()) return;
  const overlay = new Sprite(textures[0]);
  overlay.anchor.set(0, 0);
  // 烘焙像素坐标（top-down）-> 模型本地坐标（anchor 0.5 中心原点，y 向下同向）；
  // 表情尺寸用各自纹理实际尺寸（与槽位可能不同高，避免拉伸变形）
  overlay.position.set(
    faces[0].x - meta.width / 2,
    faces[0].y - meta.height / 2,
  );
  overlay.width = faces[0].w;
  overlay.height = faces[0].h;
  model.addChild(overlay);
  let faceIndex = 0;
  const applyFace = () => {
    const face = faces[faceIndex];
    overlay.texture = textures[faceIndex];
    overlay.position.set(face.x - meta.width / 2, face.y - meta.height / 2);
    overlay.width = face.w;
    overlay.height = face.h;
  };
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
    faceIndex = (faceIndex + 1) % faces.length;
    applyFace();
  };
  app.view.addEventListener("pointerdown", onPointerDown);
  ctx._imageCleanup = () => {
    app.view.removeEventListener("pointerdown", onPointerDown);
  };
}

/** 立绘 contain 取景：贴图整幅撑满较短轴居中，取景微调与 camera.fitModel 同语义（zoom 乘系数、偏移按视口比例平移）。 */
function fitImage(ctx) {
  const model = ctx.model;
  const app = ctx.app;
  const meta = ctx._imageMeta;
  if (!model || !app || !meta?.width || !meta?.height) return;
  const viewW = app.screen.width;
  const viewH = app.screen.height;
  const scale =
    Math.min(viewW / meta.width, viewH / meta.height) *
    ctx.fill() *
    (ctx.userView?.zoom ?? 1);
  model.scale.set(scale);
  model.position.set(
    viewW / 2 + (ctx.userView?.offX ?? 0) * viewW,
    viewH / 2 + (ctx.userView?.offY ?? 0) * viewH,
  );
}
