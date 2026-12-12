# spine 皮肤交互控制层（SpinePainting 状态机）

游戏 ani（spine）皮肤在主界面有一套独立于 L2D 控制层的交互状态机，本体在 Lua 侧（C# 只提供 SpineAnim/SpineAnimUI 壳，dump.cs 里 SetAction/SetActionCallBack 转发）。本文件记录其语义与配置结构；资源形态与挂载链见 spine.md，双形态切换覆盖层见 changeskin.md。

## 资料源

- 代码：社区全量快照 `.tmp/lua-community/CN/`（稀疏检出，只有 view/mgr/mod 等代码目录，无 sharecfg 配置表）。
- 配置表：`scripts/pull_lua.js` 的 SPINE 组已把下列文件并入固定清单，落 `.tmp/lua/CN/`：
  - `view/ship/spinepainting.lua` — SpinePainting 状态机
  - `view/ship/spinepaintingconst.lua` — ship_drag_datas 等配置表
  - `view/ship/spinepaintingdrag.lua` — 状态持久化
  - `view/ship/changeskinlink.lua` — 双形态 L2D→spine 联动数据
  - `view/newmain/view/painting/mainspinepainting.lua` — 主界面输入装配
  - `view/helper/shipexpressionhelper.lua` — 表情层
  - `sharecfg/ship_skin_expression.lua` / `_ex.lua` — 表情配置表

## SpinePainting 状态机（spinepainting.lua）

- 组件装配 `init()`：prefab 的 ItemList.prefabItem 全部挂 SpineAnimUI（分层预制体多分区，与 L2D 同约定）；末位分区为 mainSpineAnim。
- 待机变体：`_idleName` 初始取 `getNormalIdleName()`（HX 时用 hx_idle），拖拽项的 `change_idle` 在动作结束后经 `changePaintingIdle()` 切换待机——语义等价 L2D 的 idleIndex。
- 门控 `checkActionPlayAble()`：inAction 拦截；`lock_layer` 配置时拒层叠轨；lastPlayAction 非待机时拒 layer>0；`login` 仅 normal 待机可播；`_dragPassFlag`（动画事件 `drag_on`/`drag_off` 控制）；`action_enable` 按待机态列 ignore 名单。
- 播放器：`SetActionWithFinishCallback()` 走 mainSpineAnim 的事件回调——`"finish"` 收尾回落、`"action"` 中点回调、`bgm_*`/`bgmsingle_*` 触发 `PlayPaintingBgm("se-skin")`（与 L2D ParamBGM_loop 同一条 BGM 通路）、`effect_on/off` 显隐 effects 子节点、`drag_on/off` 切拖拽穿透。
- 全局互斥：`inAction` 同步写 `SpinePaintingConst.spine_painting_action`；界面按钮/计时器事件均先查 `isInAction()`。

## 拖拽配置 ship_drag_datas（spinepaintingconst.lua）

- painting 名键控（46 条：42 个在册 ani 皮肤 + 4 个 `_asmr` 变体）。`drag_data.type`：`drag_type_normal`（拖拽）与 `drag_type_list`（点击按队列播 clickActionList）。
- config_client 每项字段：门控 `hit`（hitArea 子物体名）/`skin`（当前 skeleton skin）/`idle`（当前待机名）/`favor`（好感度下限）/`click`（区分点击与拖拽）；动作 `action`（可数组随机）→ 结束后 `change_idle`（新待机）+ `skin_change`（切 skeleton skin，同值循环回 default）+ `action_cv`/`finish_cv`（CV，bank 名取 ShipWordHelper.RawGetCVKey，cue 名 `<事件>_<group_index>`）；辅项 `event`（转发 setEventTriggerCallback）、`fold`/`fold_chat`（折叠主界面面板）、`effect_hide`（动作期间隐特效件）、`alpha_data`（插槽 alpha 步进）、`clear_track`（SetEmptyAction 清轨）、`material`/`material_time`（spinematerials bundle 换材质定时还原）、`lit`/`lit_start`（拖动条分档联动）。
- 匹配器 `matchDragFlag()` 按序取第一个命中项；`doDragAction()` 组装 action/change_idle/cv 随机取值。
- 另有 `painting_lit_data`（qisheng_3 专属 lit UI 分档 `part_num = {0, 0.7, 1}`）、`ship_effect_action_able`（jianwu_3 login 动作隐特效）。

## 输入装配（mainspinepainting.lua）

- 命中不是网格射线：prefab 的 `hitArea/<名>` 子物体挂 EventTriggerListener；`getDragTouchAble()` 按 hit_area 名单路由。
- PointUp 时位移 <200px 判点击、≥200px 判拖拽；未命中拖拽时落到 `specialClickDic`（AssistantInfo 特殊触点，矩形 bounds 判定，与 L2D 助触同体系）。
- 表情层：`OnDisplayWorld()` 调 `ShipExpressionHelper.GetExpression(painting, word, intimacy, skinId)` → `SetAction(expr, 1)` 在 track 1 叠表情（说话时），结束 `SetEmptyAction(1)`。
- 双形态 spine 侧转场：`PlayChangeSkinActionIn/Out()` 播 `change_in`/`change_out`，`change_in_hit` 是换入后补播的拖拽项（与 L2D 侧 changeskin 覆盖层对偶，见 changeskin.md）。

## 持久化（spinepaintingdrag.lua）

- 三组 PlayerPrefs 键：`spine_painting_idle_init_<painting>_<shipId>`（待机变体）、`spine_painting_skin_init_...`（skeleton skin）、`spine_painting_lite_...`（拖动条值）。
- 保存/恢复均受 `LIVE2D_STATUS_SAVE`（设置项 SaveL2dState）门控；隐藏时 applyVisible(false) 会按 lit_start 重置 lite 值。

## 双形态联动（changeskinlink.lua）

- `CHANGE_SKIN_LINK_DATA` 以 **L2D 侧皮肤 id** 为键（499024/107103/705023 三条），`link_id` 指向 spine 侧皮肤 id。
- spinepainting.lua `updateLink()`：按 link_type=L2D_TYPE 读 L2D 拖拽参数存档（`GetSaveL2dData` → `Live2dConst.GetDragData`），对 relations 逐条匹配 `link_parameter`（参数名+数值）：
  - `change_parameter_link_skin` → `SetSkeletonSkin()` 切骨架皮肤（499024：touch_drag1=0→skin "1"、=1→skin "2"）；
  - `change_parameter_link_slot` → slotOverride 每帧 `Skeleton:SetAttachment(槽, 附件)` 换挂（705023：touch_drag1/2/7 三参数组合 → `ab_sync_<组合>` 前缀的同步附件表，每次 UpdateLocal 重刷）。
- 即 L2D 形态的拖拽状态会把 spine 形态的姿态/着装同步成对应变体——双形态状态贯通的机制本体。

## 表情配置（ship_skin_expression.lua）

- painting 名键控；字段按语音类型（main_3/touch/home/mail/propose/feeling1..5/win_mvp/lose/expedition/battle 等）给表情动作名（"1"/"2" 等）；`main_ex` 与 `_ex` 表是好感度扩展（shipexpressionhelper.lua 的 ex 分支按 intimacy 取档）。
- 命中规则：按 `ShipWordHelper.GetMainSceneWordCnt` 与词编号比较决定取主档还是替换档。

## spine_use_live2d 定案

- ship_skin_template 全表 2907 条里仅 `ailunsamuna_3`（101452，char/ 类 L2D bundle）为 1。
- 唯一作用点 live2d.lua/live2dpainting.lua：**无视 SaveL2dState 设置强制保存/恢复交互状态**（它有 spine 双形态要读同一份状态）。不是"spine 皮肤复用 L2D 交互"——ani 皮肤的交互配置源是 ship_drag_datas，不走 ship_l2d。
- 该皮肤在 ship_l2d 有 3 条配置（10145201/02/03：TouchDrag1/2→Param88/89→touch_idle1/2，Param90 type5 const_fit 收束）。

## 与查看器的差距（还原路线备忘）

查看器已落地的部分：表情覆盖层**识别与默认选择**（src/l2d/spine/expressions.js `expressionOverlays()`——纯 attachment 时间轴动画、数字名升序，挂载层常挂首个，单测 test_spine_expressions.mjs）。其余交互全旁路（spineMount.js 不建 runtime/orch）。游戏语义若要还原：

1. 烘焙 ship_drag_datas → 每皮肤交互配置（等价 L2D interaction.json 路径，extract.js spine 分支可挂）。
2. SpinePainting 状态机：inAction 门控 + idle 变体链 + drag_type_normal/list 播放器；事件协议（bgm_/effect_/drag_）用 pixi-spine trackEntry listener 对接。
3. hitArea 命中：prefab 子物体矩形需从预制体 RectTransform 提取（cameraCoverRects 同思路，extract 期烘焙）。
4. skeleton skin 切换：pixi-spine 原生 setSkin；skin_change/changeSkinLink 均可落。
5. 表情映射：ship_skin_expression 表按语音类型选表情、经触发面板/动作事件在 track 1 切换（识别层已有，差映射）。

## 第一期还原（2026-12-13 落地）

「拖拽/点击 → 动作 → 换待机/换骨架皮肤」主链已还原，以下为落点与 schema。

### 烘焙产物（spine.json 新增字段）

- `dragData`（scripts/extract/spineDrag.js `bakeSpineDragData()`，源 = spinepaintingconst.lua 的 `ship_drag_datas`）：`{type: "normal"|"list", lockLayer, actionEnable?, config[]}`；config 条目 `hit/skin/click/idle/action/changeIdle/event/skinChange/actionCv/finishCv/fold/effectHide/clearTrack/active/isDefault/favor/lit...`，string|Array 原型保留（游戏 doDragAction 按源类型分流：同表成对随机 / idle 同位取动作 / 补账字符串直用与数组独立随机）。快照缺文件时字段缺省 = 全旁路。
- `hitAreas`（spineBake.js `resolveHitAreaRects()`）：预制体 hitArea 容器下全部命名子触区矩形 `{[名]: {cx, cy, width, height}}`（UGUI 坐标）；单矩形 `hitArea` 保留取景用。
- 起播语义：`startPart()` 恒循环（prefab startingLoop 全为 false，照抄会停格，见 traps.md）。

### 运行时

- 状态机：src/l2d/spine/interaction.js `createSpineInteraction()`——`matchDragEntry`（hit/skin/idle/click 门控，favor 视为满足）/ `resolveDragAction` / `canPlayAction`（inAction、dragPass、login 仅 normal、action_enable）；pixi 副作用层做单播收尾链（skinChange → changeIdle → 表情复位）、list 型点击队列、spine 事件协议（drag_on/off 联动、bgm_/effect_ 留痕）。单测 test_spine_interaction.mjs（合成配置）。
- 接线：spineMount.js 单骨架挂载尾段创建 `ctx.spineInteract`（分层预制体旁路 = 游戏复位语义），换挂与 ctx.runtime 同帧置 null；gestures.js onPointerUp spine 分支——指针 → 模型本地系 → hitAreas 矩形命中（与 spineFit.hitAreaFrame 同口径）→ tap/drag 分派。
- 一期不做：CV/BGM 音频、material 换装、alpha_data、multiple_face、changeSkinLink 联动、表情语音映射、状态持久化。

### 双形态（ani↔ani）

- `isDual` 放宽为 `entry.ani && entry.altPaintings`（原要求 l2d:true，漏掉 ani↔ani）：yunlong_2/3、tianjinfeng_2/3、i404_2/3、weikesibao_2/3 四对。
- FormToggle 文案按基底类型取 L2D/ANI 或双 ANI（spine↔spine 两段都是动态皮肤）；换入组 ani↔ani 走 change_in（进侧缺失回落 login，yunlong_3 实测只有 change_out）。
- 缺换出动画方向的黑幕补偿（对齐游戏黑屏再亮起）：App.vue setForm 回退分支 playAndWait 失败 → `stage.curtain(true)` 黑入 → 闸门放行换挂 → mount/index.js `settle()` 撤幕；15s 兜底。

### 全面差分审计（转换链的验收标准）

- 探针：scripts/tests/probe/spine_audit.mjs——parseSkel(4.3) vs 转换 JSON 全类别逐字段对账（骨骼 inherit/层级、四类约束 order/bones/target/offsets/mixes、皮肤附件含加权流逐值还原、全部时间轴类型的帧时刻/值/**曲线逐段**）。0 分歧 = 转换语义与 4.3 解析一致。
- 纪律：**症状驱动的逐个修复 = 调查不全面**。转换链类问题先跑审计器拿完整分歧清单、对照官方 4.3 SkeletonBinary/BonePose/PathConstraint 逐类核实语义后统一敲定，不许修一个冒一个（该纪律来自 yunlong 皮肤排障：startingLoop 停格 → 约束 mix 错位 → path mixY 三个症状同根，审计后一次修全）。
- 运行时数学层的对照基准：官方 4.3 分支源码（BonePose.ts/PathConstraint.ts，.tmp/spine43ref/）；已验证骨骼 Normal/NRR 合成逐帧零分歧，path 约束仅弧长细分精度差（pixi 10 段 vs 官方 16 段，亚像素）。
