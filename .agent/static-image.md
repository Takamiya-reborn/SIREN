# 静态立绘运行时（取景、背景、表情、注入）

纯静态立绘（painting 散件拼装）的查看器运行时链（`src/image/mount/imageMount.js`）与
游戏端对应机制。烘焙产物格式见 extract.md「纯静态立绘」节，资源结构见 docs/unpack.md 3.6；
mobile 分支的提取编排/目录接入见 mobile.md「静态形态链」。

## 取景定案（2026-12-19 用户定稿）

- **显示公式**：`scale = 视口高 / REF_H × 根摆位 scale`，REF_H = 1100（`fitImage` 常量）。
  根摆位 scale = prefab 根 MeshImage 的 localScale（烘进 `meta.frame.scale`，如
  suweiaitongmeng_3=0.72、suweiaitongmeng_4=0.64）。L2D 基底静态 ~120% 视口高（刻意
  大于满高），spine 基底（画布更大）溢出裁切更多。个性化走 HUD 注入
  zoom/offX/offY（`ctx.userView`，fitImage 消费）。
- **位置刻意居中**（用户定稿，有意与游戏不同）：查看器的状态触发面板是悬浮蒙板、不占
  画面空间，立绘无需让位；游戏档案页的状态面板嵌在版式里挤占一侧，立绘因此带偏移。
  游戏内实际定位 = 立绘偏移（模板 `live2d_offset` 前两位，如 suweiaitongmeng_3 =
  (100,0)）+ 容器 y（−67pt，ui_shipprofileui 的 paint 节点 bottom-anchored 高
  canvasH−134，中心恒在画布中线下 134/2）——机制记录在案，查看器不采用。prefab 根
  authored anchoredPosition（如 −403）是 prefab 默认摆位的另一语境，档案页不用，
  烘焙不取。
- 无 `meta.frame` 的历史产物退回 contain 拟合。

## 背景：独立层恒 cover

- 烘焙端把档案页背景（`bg/star_level_bg_<模板bg>`）**独立落盘** `<id>.image.bg.png`
  （`meta.bgFile`），不再合成进画布——游戏内该背景是 staticBg 独立全屏层，合成进画布
  会把背景裁在画布框内、与游戏构图不符。
- 运行时背景垫底**恒 cover**：`max(视口W/图W, 视口H/图H)` 等比铺满、居中、裁溢出
  （不拉伸变形），**不吃注入**（zoom/offX/offY 只作用于立绘本体，游戏内背景同理不受
  立绘调整影响）。
- alt 侧（spine 系静态退化）无 catalog 条目，bgBundle 名回退模板 `bg` 字段推
  `star_level_bg_<bg>`（extract.js）；pull_bundles 按名索引不含 bg 类别，缺包时烘焙
  warn 并跳过背景层（需 adb 手拉或 UI 拉取闭包命中）。

## 表情：表驱动换脸 + 脸槽循环

- 数据源 = `ship_skin_expression` 表（词条类别 → 脸名，空串 = 无表情）：烘焙经
  `bakeSpineExpression(...).kinds` 注入 `meta.expressions`；脸名对应 `faces/<名>.png`
  （paintingface bundle 的 1..N 编号）。
- 游戏语义（ShipExpressionHelper + 档案页 UpdatePaintingFace 反汇编）：表情由台词/词条
  驱动，空表情 = 默认脸 = prefab 自带（face 节点 setActive(false)）。
- 查看器：挂载初始 = 默认脸（不叠覆盖层）；脸槽点击循环 默认 → 1..N → 默认；
  状态触发面板词条点击走 `Stage.play` 的 image 链分派 `ctx._imagePlay(kind)` 换脸
  （kind = 词条类别名，缺脸名/空映射回默认，旧产物无 expressions 字段 = 词条 no-op）。
- 已知限制：`paintingface/<名>_sub` 二级脸层（face_sub 子节点）未烘未挂，样本皮肤无此层。

## 游戏端适配机制（逆向参考）

- **三层**：① `CameraMgr.Adapt`（dump.cs 反汇编）把设备宽高比 clamp 到
  `AspectRatioRange` 喂相机（letterbox + 刘海 paddingCanvas）；② UI 画布参考宽
  1334pt（与 L2D 链同坐标系，见 runtime.md）；③ `PaintingScaler`
  （ILayoutSelfController，UpdatePaintings 反汇编）。
- **PaintingScaler 帧机制**：立绘 prefab 有独立根 `frameContain`（恒等 Transform）挂
  14 个场景框（chuanwu/zhuangbei/mainnormal/mainfullscreen/kanban/jiesuan/huode/
  build/biandui/duihua/info/pifu/wedding/lihuisha），框 = 内容局部系裁切窗；场景按
  `FrameName`（如 ShipMainScene 详情页非装备页 = chuanwu、装备页 = zhuangbei）取框，
  框宽高比写入容器 AspectRatioFitter（m_tween 插值），立绘随框映射。已烘
  `meta.frames`（画布 top-down 像素框），查看器主路径不消费，留作场景构图复刻。
- 档案页静态立绘**不走帧裁切**，近乎全幅显示（paintOffset 定位，见上）。

## C# 语义核对链

- 设备（如 adb 端口 5557 的模拟器）`/sdcard/il2cpp_dump/` 存 libil2cpp.so +
  global-metadata.dat；`node scripts/pull_cs.js --serial <设备>` 自动拉 APK 提取
  arm64 对并跑 Il2CppDumper → `.tmp/cs/dump/dump.cs` + script.json。
- `node scripts/disasm.js <offset> <size>` 小窗口反汇编（勿全量扫描，见 traps.md）。
  注意：该包 Offset = RVA − 0x4000；方法体常挂在 SetLayout 系尾调的目标处，dump.cs
  的 Slot 序不等于调用关系，按 offset 区间长度判断真主体（UpdatePaintings ≈0x69C 字节
  才是 PaintingScaler 真逻辑，UpdatePainting 本体为空）。
