/**
 * 交互点可视化提示（测试用）：每个命中区一个游戏内风格的呼吸光圈标在其 drawable 网格顶点质心（拖拽区附方向尖角），外加网格实际形状的绿框轮廓（= 游戏 CubismRaycaster 的精确判定范围，与 meshHitTest 同一几何；框可由设置子开关关闭，只门描边，点与标签保留）。
 * 只画当前可交互的分区；被挡下（冷却/单触发已播/播放中）、未实现触发类型、无机器的隐藏网格一律不画；机器分区的隐藏网格照画（游戏路由纯几何射线，隐藏但在位的标记照样可触发）；画布内采不到落脚点的出画/被盖分区藏点与标签、绿框照画（出屏分区游戏里物理上点不到，画布内露出的框仍是真实判定范围）；位置每帧跟随模型，状态变化（冷却结束/变体切换）时点随之隐现。
 * 可交互判定按真实路由分家：机器分区（ship_l2d 有 draw_able_name 匹配）由拖拽参数机接管，不查 interaction.json 的参数门控——可见性按机器自身的可触发条件（冷却/单触发/播放中/重复 idle 豁免/type 9 点参档位，取编排器路由到的那台，与游戏 GetDragPart 的"注册顺序第一台赢"一致）判定；无机器的分区（touch_head/body 等 C# 路径）才按起播门控（canPlay）判定。
 * 标签显示分区驱动的参数（编排器 l2d.json 的 draw_able_name -> parameter），不用网格自己的名字：部分皮肤的网格名与反应编号是错位的（shengluyisi_5: TouchDrag23 网格驱动 touch_drag25、TouchDrag25 驱动 touch_drag29——游戏 sharecfg ship_l2d 原始数据即如此），按网格名标注会把 drag25 的范围/中心画到 TouchDrag25 网格上，与实际驱动参数对不上。
 * 多台机器共用同一分区时参数用 "+" 连接，无机器的分区（摸头/普通触摸等）沿用网格名；标签整体走紧凑记法（hintText）：剥 touch_/Param 前缀、同族参数只写数字差。
 * 判定引导环：type 11 区间机的判定参数被在播动作扫描时，在判定分区质心叠两层背景圆盘——外盘静止、内盘随扫描值向中心芯收缩（游戏 UI 引导层的同角色复刻，常显不随"显示交互点"开关），内盘边色 = 现值所在区间段。
 * 文件划分：本文件是工厂壳（闭包状态 + rebuild/destroy/update），路由在 route.js、几何件在 geometry.js、标签在 labels.js、判定引导环子工厂在 judgeRings.js、锚点元凶诊断在 anchorSweep.js。
 */
import { Container, Graphics, Text } from "pixi.js";
import { boundaryEdges, boundaryLoops, meshHitTest } from "../hitTest.js";
import { routeWinner, resolveRoute } from "./route.js";
import { zoneParams, hintText } from "./labels.js";
import { createJudgeRings } from "./judgeRings.js";

/** 分区网格的模型空间质心（相机无关，锚点位移对照用） */
function centroid(runtime, idx) {
  const verts = runtime.model.internalModel.getDrawableVertices(idx);
  let mx = 0;
  let my = 0;
  for (let j = 0; j < verts.length; j += 2) {
    mx += verts[j];
    my += verts[j + 1];
  }
  const vn = verts.length / 2;
  return { mx: vn ? mx / vn : 0, my: vn ? my / vn : 0 };
}

/** 分区网格的模型空间质心 + 画布内顶点数（被挡分区的出画/入画分诊与读数共用） */
function screenStats(runtime, idx, W, H) {
  const verts = runtime.model.internalModel.getDrawableVertices(idx);
  let mx = 0;
  let my = 0;
  let inView = 0;
  for (let j = 0; j < verts.length; j += 2) {
    mx += verts[j];
    my += verts[j + 1];
    const p = runtime.model.toGlobal({ x: verts[j], y: verts[j + 1] });
    if (p.x >= 0 && p.y >= 0 && p.x <= W && p.y <= H) inView++;
  }
  const vn = verts.length / 2;
  return { mx: vn ? mx / vn : 0, my: vn ? my / vn : 0, inView };
}

/**
 * 交互点提示层工厂：update 每帧调用，返回 HUD 读数（状态参数 + 非默认残留，供测试对照）；提示层未建/隐藏/无运行时时返回 null
 * @param app pixi Application（提示层挂到其 stage）
 * @param getRuntime () => InteractionRuntime | null，每帧取当前运行时
 * @param getVisible () => boolean，提示层开关
 * @param getOrch () => DragOrchestrator | null，拖拽参数机编排器
 * @param getZonesVisible () => boolean，判定框（网格轮廓描边）开关；关后点与标签保留，缺省恒开
 * @param getDense () => boolean，调试读数消费方在场（HUD 调试/注入面板开）：关时不可交互
 *   分区不读网格顶点不产读数（省每帧最大头的几何开销），可交互分区的点与框照画；缺省恒稠密
 * @returns {{ rebuild(model): void, destroy(): void, update(): {state: [string, number][], carried: [string, number][]} | null }}
 */
export function createInteractionHints(
  app,
  getRuntime,
  getVisible,
  getOrch = null,
  getZonesVisible = null,
  getDense = null,
) {
  let layer = null;
  let hints = [];
  /** drawable 下标 -> 边界环拓扑（顶点下标序列），随模型切换在 rebuild 清空 */
  let loopCache = new Map();
  /** 环序号 -> 全局坐标扁平数组（每帧复用，只重写值） */
  let scratchPolys = new Map();
  /** 分区质心路由缓存：key = idle 变体|在播动作，变了才整体重算——meshHitTest 全 drawable 遍历太重，不能每帧×每分区跑；姿态在变体间漂移小，够诊断用 */
  let routeKey = null;
  const routeMap = new Map();
  /** 路由缓存按画布尺寸失配的静默清空计时：拖拽窗口时 W×H 逐帧变，立即清空会逐帧触发
   * resolveRoute 的 meshHitTest 全 drawable 遍历（拉伸窗口卡死的重要一份），静默 150ms 后一次清 */
  let routeResetTimer = 0;
  /** 判定引导环子工厂（常显，挂 stage 不随"显示交互点"开关）：ringG 图形、逐门动效状态与 HUD 读数都在里面 */
  let rings = null;

  return {
    rebuild(model) {
      this.destroy();
      layer = new Container();
      const areas = model.internalModel.hitAreas ?? {};
      hints = Object.entries(areas).map(([name, area]) => {
        const dot = new Graphics();
        const label = new Text(name, {
          fontSize: 9.5,
          fill: 0xf4fbff,
          letterSpacing: 0.4,
          dropShadow: true,
          dropShadowColor: 0x0b1522,
          dropShadowAlpha: 0.65,
          dropShadowBlur: 2,
          dropShadowDistance: 1,
        });
        label.alpha = 0.72;
        layer.addChild(dot, label);
        return { name, idx: area.index, dot, label };
      });
      app.stage.addChild(layer);
      rings = createJudgeRings(app, getOrch);
      app.stage.addChild(rings.g);
    },

    destroy() {
      if (layer) {
        app.stage.removeChild(layer);
        layer.destroy({ children: true });
        layer = null;
      }
      if (rings) {
        rings.destroy();
        rings = null;
      }
      hints = [];
      loopCache = new Map();
      scratchPolys = new Map();
      clearTimeout(routeResetTimer);
      routeResetTimer = 0;
      routeMap.clear();
      routeKey = null;
    },

    update() {
      if (!layer) return null;
      const runtime = getRuntime();
      if (!runtime) {
        if (rings) rings.hide();
        layer.visible = false;
        return null;
      }
      // 判定引导环先画（常显层）；读数在无 runtime/无门时也产出（rings.reads）
      rings?.draw(runtime, hints);
      if (!getVisible()) {
        layer.visible = false;
        return null;
      }
      layer.visible = true;
      const core = runtime.model.internalModel.coreModel;
      const hasOpacity = typeof core.getDrawableOpacity === "function";
      // 调试读数消费方在场（HUD 调试/注入面板开）才逐分区产读数；关时不可交互分区
      // 不读网格顶点（每帧最大头的几何开销），点与框照画
      const dense = getDense?.() ?? true;
      // 提示层直挂 stage，坐标 = 舞台全局 = 画布 CSS px；可视区即画布矩形
      const W = app.screen.width;
      const H = app.screen.height;
      // 逐分区读数（HUD"交互点"组）：点 / 框无点 + 原因 / 被挡 / 出画，按真实现象分诊
      const dotReads = [];
      // 游戏内风格柔和呼吸脉动相位（~2.2s 周期），全分区共用一个相位
      const pulse = (Math.sin((performance.now() / 1000) * 2.8) + 1) * 0.5;
      // 呼吸相位量化成 13 步：几何签名把相位计入，呼吸时光圈重画落在离散步上，
      // 步与步之间维持主版本省绘（相邻整帧相位差 < 1/13 步时不重 tessellate）
      const pq = Math.round(pulse * 12);
      for (const h of hints) {
        // 标签 = 分区驱动的参数（见函数注释），逐帧解析：编排器随模型热切换
        // 网格名与反应编号错位的皮肤（shengluyisi_5 的 TouchDrag14 驱动 touch_drag21 等）标签里参数前带上分区名，才对得回分区
        const orch = getOrch?.();
        const machines = orch?.machinesForZone(h.name) ?? [];
        const hasMachine = !!machines.length;
        // 机器分区不按透明度跳过（游戏路由是纯几何射线，隐藏但在位的标记照样可触发，见
        // gestures.js machineZonesAt 注释）；无机器分区才按隐藏网格跳过（C# 路径的命中层
        // 恒可见，此分支兜底摆位零件等）。先做不依赖几何的可交互判定，被挡下的分区在
        // 调试读数不在场时连网格顶点都不读
        if (
          !hasMachine &&
          (!hasOpacity || core.getDrawableOpacity(h.idx) <= 0.001)
        ) {
          h.dot.visible = h.label.visible = false;
          if (dense) {
            const { mx, my } = centroid(runtime, h.idx);
            dotReads.push({
              name: h.name,
              status: "网格隐藏",
              bad: false,
              mx,
              my,
              op: hasOpacity ? core.getDrawableOpacity(h.idx) : null,
            });
          }
          continue;
        }
        // 判定与颜色分家时的两套判据（见函数注释）：机器分区看参数机的可触发条件（type 9 点参机 parameter 为空、读的是他参，不能挂在 params 上判），无机器分区看 interaction.json 的起播门控
        const state = hasMachine ? orch.zoneInteractable(h.name) : null;
        const interactable = hasMachine
          ? state === true
          : runtime.canPlay(h.name);
        if (!interactable) {
          h.dot.visible = h.label.visible = false;
          if (dense) {
            // 画布内顶点数：被挡/无路由分区据此分"出画（泊位上的标记，物理上点不到）"与"入画（点得到却被挡，门控嫌疑）"
            const { mx, my, inView } = screenStats(runtime, h.idx, W, H);
            dotReads.push({
              name: h.name,
              status: inView
                ? state === null
                  ? "未实现:入画"
                  : "挡:入画"
                : "挡:出画",
              bad: inView > 0,
              mx,
              my,
              op: hasOpacity ? core.getDrawableOpacity(h.idx) : null,
            });
          }
          continue;
        }
        const verts = runtime.model.internalModel.getDrawableVertices(h.idx);
        // 模型空间质心（相机无关）：健康/异常两态的锚点位移对照用；画布内顶点数作路由缓存失效信号（见下）
        let mx = 0;
        let my = 0;
        for (let j = 0; j < verts.length; j += 2) {
          mx += verts[j];
          my += verts[j + 1];
        }
        const vn = verts.length / 2;
        mx = vn ? mx / vn : 0;
        my = vn ? my / vn : 0;
        // 画布内顶点数：入画判定（路由与读数共用）
        let inView = 0;
        for (let j = 0; j < verts.length; j += 2) {
          const p = runtime.model.toGlobal({ x: verts[j], y: verts[j + 1] });
          if (p.x >= 0 && p.y >= 0 && p.x <= W && p.y <= H) inView++;
        }
        h.label.alpha = 0.72;
        const params = zoneParams(orch, h.name);
        const g = runtime.model.toGlobal({ x: mx, y: my });
        // 真实网格形状（边界环，模型空间顶点转全局坐标）：与 meshHitTest 同一几何 = 游戏 CubismRaycaster 的精确判定范围；包围盒会多出凹形/镂空处的大片空白，画框才能对照出"游戏点不到但包围盒覆盖"的区域
        let loops = loopCache.get(h.idx);
        if (loops === undefined) {
          loops = boundaryLoops(core.getDrawableVertexIndices(h.idx) ?? []);
          loopCache.set(h.idx, loops);
        }
        // 网格三角形下标：重定位的可见区点测与非流形网格的逐边描边共用
        const indices = core.getDrawableVertexIndices(h.idx) ?? [];
        // 遮挡/出画处理：提示点只钉在画布内的可触发位置（resolveRoute，锚点 = 画布内可见部分质心）。
        // 机器分区一律重定位——巨大网格的全顶点质心可能落在画布边缘的露出死角，不代表实际交互区；质心被其它分区盖住（名单序被压过）时同样靠它搬点
        // 无机器分区（摸头/普通触摸等 C# 路径，网格都在角色身上）只在质心出画时重定位，质心在画布内就钉质心
        // 出屏分区游戏里物理上点不到（C# GetDragPart 的射线恒过 Input.mousePosition，屏幕内坐标），画布内采不到落脚点（整网格出画/可路由区全被盖死/非流形网格连不成环）则藏点与标签，绿框照画（画布内的露出部分仍可见）
        // 路由结果按 idle 变体/在播动作缓存，变了才重算：缓存的是挂载信息（三角形重心坐标或质心锚），全局位置每帧随当前顶点重算，呼吸/动作形变时点跟着网格走；不追加"←胜者"文字标记：路由定案后点已搬走
        let spot = g;
        let dotLost = false;
        let lostWhy = "";
        const isMachine = !!orch?.machineByZone(h.name);
        const offView = g.x < 0 || g.y < 0 || g.x > W || g.y > H;
        if (isMachine || offView) {
          // 画布尺寸进键：resize 后搬点位置随可视区变化，旧值作废（静默 150ms 后一次清空，
          // 见 routeResetTimer 注释——拖拽窗口期间旧路由的位置短暂陈旧，提示层可接受）
          const key = `${orch?.idleIndex ?? ""}|${orch?.playActionName ?? ""}|${W}x${H}`;
          if (routeKey !== key) {
            routeKey = key;
            clearTimeout(routeResetTimer);
            routeResetTimer = setTimeout(() => routeMap.clear(), 150);
          }
          // 缓存随姿态失效：标记网格由摆位参数驱动（不进上面的键），泊位↔上身切换时 idleIndex/playActionName 都不变，
          // 只按动作键缓存会让旧路由长期滞留（泊位上算出的 lost 挂住，网格上身后面框在点不在）。
          // 入画顶点数 + 质心位置变了即重算，呼吸形变（亚像素抖动）不触发
          const sig = `${inView}|${Math.round(g.x)}|${Math.round(g.y)}`;
          const cached = routeMap.get(h.name);
          let r = cached && cached.sig === sig ? cached.r : null;
          if (!r) {
            r = resolveRoute(
              runtime,
              orch,
              h.name,
              loops,
              verts,
              indices,
              g,
              W,
              H,
              isMachine,
            );
            routeMap.set(h.name, { r, sig });
          }
          if (r.lost) {
            dotLost = true;
            lostWhy = r.lost;
          } else if (r.bary) {
            // 钉在网格面上（三角形重心坐标）：每帧按当前顶点插值，随呼吸/动作形变走，与绿框同一几何
            const i3 = r.t * 3;
            const a = runtime.model.toGlobal({
              x: verts[indices[i3] * 2],
              y: verts[indices[i3] * 2 + 1],
            });
            const b = runtime.model.toGlobal({
              x: verts[indices[i3 + 1] * 2],
              y: verts[indices[i3 + 1] * 2 + 1],
            });
            const c = runtime.model.toGlobal({
              x: verts[indices[i3 + 2] * 2],
              y: verts[indices[i3 + 2] * 2 + 1],
            });
            spot = {
              x: r.bary[0] * a.x + r.bary[1] * b.x + r.bary[2] * c.x,
              y: r.bary[0] * a.y + r.bary[1] * b.y + r.bary[2] * c.y,
            };
          } else {
            // 质心锚（完全可见且可路由/落点挂不上三角形）：每帧用当前顶点重算，同样跟随
            spot = g;
          }
        }
        // 标签 = 分区驱动的参数（见 hintText 注释）：同名不重复、错位分区拼数字差（drag14:21），比全名短一个量级
        const text = hintText(h.name, params);
        if (h.label.text !== text) h.label.text = text;
        // 判定框是否随点显示（设置子开关，只门描边）：loops/verts 照算——路由重定位依赖同一几何
        const drawZones = getZonesVisible?.() ?? true;
        h.dot.visible = true;
        h.dot.position.set(0, 0);
        // 走到这里的都是当前可交互的分区，恒绿
        const color = 0x4fc08d;
        // 拖拽区方向尖角按机器实际可拖轴向显示（左右 / 上下 / 四向），轴向静态，进签名
        const hasDragX = machines.some((m) => !!m.offsetX);
        const hasDragY = machines.some((m) => !!m.offsetY);
        // 量化几何签名：点/框全局坐标整型化后累计（呼吸相位取量化步、拖拽轴向计入），
        // 与上帧比对——相同则跳过 Graphics 重画（clear+逐顶点重描每帧重 tessellate；
        // 呼吸亚像素形变被整型化吸收为不重画）。点圈与描边都按整型坐标落笔，保证
        // "签名相同 = 画面内容相同"；退化逐边描边路径（非流形网格）的边几何不进签名，
        // 靠质心随顶点位移兜底（对称形变罕见，可接受）
        const sx = Math.round(spot.x);
        const sy = Math.round(spot.y);
        let chk =
          (drawZones ? 1 : 0) +
          (dotLost ? 2 : 0) +
          (hasDragX ? 17 : 0) +
          (hasDragY ? 19 : 0) +
          pq * 13 +
          sx * 3 +
          sy * 7;
        let polys = null;
        if (drawZones && loops) {
          // 顶点下标序列 -> 全局坐标扁平数组（缓存复用，每帧只重写值），写入时整型化并累计签名
          polys = loops.map((loop, li) => {
            let pts = scratchPolys.get(li);
            if (!pts || pts.length !== loop.length * 2) {
              pts = new Array(loop.length * 2);
              scratchPolys.set(li, pts);
            }
            for (let j = 0; j < loop.length; j++) {
              const p = runtime.model.toGlobal({
                x: verts[loop[j] * 2],
                y: verts[loop[j] * 2 + 1],
              });
              const qx = Math.round(p.x);
              const qy = Math.round(p.y);
              pts[j * 2] = qx;
              pts[j * 2 + 1] = qy;
              chk += qx * 3 + qy * 7;
            }
            return pts;
          });
        }
        if (h.dot.chk !== chk) {
          h.dot.chk = chk;
          h.dot.clear();
          if (drawZones && polys) {
            h.dot.lineStyle(1, color, 0.8);
            for (const pts of polys) {
              h.dot.moveTo(pts[0], pts[1]);
              for (let j = 1; j < pts.length / 2; j++) {
                h.dot.lineTo(pts[j * 2], pts[j * 2 + 1]);
              }
              h.dot.lineTo(pts[0], pts[1]);
            }
          } else if (drawZones) {
            // 非流形网格连不成干净边界环：退化为逐条描边界边（boundaryEdges，只被一个三角形使用的边）——形状与环描边一致，只是没串成回路
            // 不做形状填充，统一只画绿框
            h.dot.lineStyle(1, color, 0.8);
            for (const [a, b] of boundaryEdges(indices)) {
              const pa = runtime.model.toGlobal({
                x: verts[a * 2],
                y: verts[a * 2 + 1],
              });
              const pb = runtime.model.toGlobal({
                x: verts[b * 2],
                y: verts[b * 2 + 1],
              });
              h.dot.moveTo(Math.round(pa.x), Math.round(pa.y));
              h.dot.lineTo(Math.round(pb.x), Math.round(pb.y));
            }
          }
          // 交互点光圈钉在 spot（画布内的可点位置，出画/被盖时已搬走）；真实质心不留痕（空心环会被当成第二个交互点的"幽灵点"），网格本尊的位置看绿框即可。
          // 游戏内风格：通透白 + 淡青呼吸光圈 + 内核亮点，拖拽区外侧附方向尖角；相位用量化步，与签名省绘同调
          if (!dotLost) {
            const glowColor = 0x9beeff;
            const coreColor = 0xffffff;
            const step = pq / 12;
            // 外圈柔和呼吸扩散光环
            h.dot.lineStyle(1.4, glowColor, 0.42 - step * 0.32);
            h.dot.drawCircle(sx, sy, 11.5 + step * 6.5);
            // 主细环 + 通透淡青内晕
            h.dot.lineStyle(1.4, coreColor, 0.8);
            h.dot.beginFill(glowColor, 0.18 + step * 0.08);
            h.dot.drawCircle(sx, sy, 9.5);
            h.dot.endFill();
            // 中心高光圆点
            h.dot.lineStyle(0);
            h.dot.beginFill(coreColor, 0.94);
            h.dot.drawCircle(sx, sy, 3.3);
            h.dot.endFill();
            // 拖拽方向提示小尖角（按机器实际可拖轴向显示左右 / 上下 / 四向）
            if (hasDragX || hasDragY) {
              const arrowAlpha = 0.72 + step * 0.22;
              const d = 14.5 + step * 1.5;
              const s = 3.2;
              h.dot.lineStyle(1.4, coreColor, arrowAlpha);
              if (hasDragX) {
                h.dot.moveTo(sx - d + s, sy - s);
                h.dot.lineTo(sx - d, sy);
                h.dot.lineTo(sx - d + s, sy + s);
                h.dot.moveTo(sx + d - s, sy - s);
                h.dot.lineTo(sx + d, sy);
                h.dot.lineTo(sx + d - s, sy + s);
              }
              if (hasDragY) {
                h.dot.moveTo(sx - s, sy - d + s);
                h.dot.lineTo(sx, sy - d);
                h.dot.lineTo(sx + s, sy - d + s);
                h.dot.moveTo(sx - s, sy + d - s);
                h.dot.lineTo(sx, sy + d);
                h.dot.lineTo(sx + s, sy + d - s);
              }
            }
          }
        }
        // dotLost（出画/被盖且画布内采不到落脚点）只藏点与标签：物理上点不到的位置不画误导性的点，绿框上面已照画
        h.label.visible = !dotLost;
        h.label.position.set(spot.x + (hasDragX ? 21 : 14), spot.y - 6);
        if (!dense) continue;
        if (dotLost) {
          // 出画 = 整网格在画布外（框也不可见，泊位标记常态）；无采样/被盖 = 框在画布上却没点，诊断重点
          dotReads.push({
            name: h.name,
            status: lostWhy === "出画" ? "无点:出画" : `框无点:${lostWhy}`,
            bad: lostWhy !== "出画",
            mx,
            my,
            op: hasOpacity ? core.getDrawableOpacity(h.idx) : null,
          });
        } else {
          dotReads.push({
            name: h.name,
            status: isMachine || offView ? "点" : "点:质心",
            bad: false,
            mx,
            my,
            op: hasOpacity ? core.getDrawableOpacity(h.idx) : null,
          });
        }
      }
      const state = [...runtime.statePids].map((pid) => [
        pid,
        Number(runtime.paramValue(pid).toFixed(2)),
      ]);
      // 连续摆位只报节点里的非默认残留（实时值被逐帧曲线扰动，不适合读数）
      const carried = [...runtime.carryPids]
        .filter(
          (pid) =>
            Math.abs((runtime.node.get(pid) ?? 0) - runtime.paramDefault(pid)) >
            runtime.eps,
        )
        .map((pid) => [pid, runtime.node.get(pid)]);
      return { state, carried, rings: rings ? rings.reads() : [], dots: dotReads };
    },
  };
}

