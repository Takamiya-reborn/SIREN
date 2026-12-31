# 架构与任务→文件映射

碧蓝航线 Live2D 皮肤查看器：从游戏客户端提取资源，重组为标准 Cubism 模型（moc3 v4/v5），在浏览器中还原动画与交互；ani 类动态皮肤（spine 骨架，见 spine.md）走独立提取与挂载链。技术栈 Vue 3 + Vite + PixiJS 6 + pixi-live2d-display + @pixi-spine/all-4.1，工具链纯 Node（见 extract.md）。

锚点格式为「文件 + 函数符号」，grep 函数名即达实现；改代码时同步更新本文锚点。

## 实现纲领（自 README 迁入，2026-12-31）

游戏资源的目录、文件职责与开发技术见 docs/azurlane.md；提取、解析以及如何将结果还原为可运行模型见 docs/unpack.md。查看器本身只保留以下几条实现纲领：

- 前端使用 Vue 3 + Vite，PixiJS 与 pixi-live2d-display 负责模型加载和渲染；bundled 的 Cubism Core 为 5.x，向后兼容加载 4/5 两代 moc3。
- dev server 实时扫描 `models/<角色>/<皮肤id>/`，前端按模型入口加载皮肤，无需手工登记。
- 标准 Cubism 资源负责渲染，`char.json`、`interaction.json`、`l2d.json` 和 `profile.json` 作为本项目扩展数据，分别承载基础交互参数、动作状态信息、参数机配置和档案页词条按钮清单。
- `fades.json` 保存 Unity Animator 按动作提取的 AnyState 转场时长；查看器按 clip 应用交叉渐变，并让交互参数复位使用同一时长，缺失时回退到 300ms。
- 侧栏未烘焙条目的缩略图自动回退游戏自带 dock 卡：dev server `/api/thumb` 按目录白名单两档拉取（热更目录对账 → 装机 APK `shipyardicon` 单条流式抽取，模拟器优先于远程设备），解码走 worker 线程不阻塞挂载期资产请求，与游戏内「缩略图与模型加载并行」的懒加载节奏同款；产物落 `.tmp/thumbs` 磁盘缓存（机制详见 extract.md 缩略图节）。
- 侧栏皮肤清单支持「最新/名称」排序：「最新」按商城上架计数器从新到旧（`shop_id` 随目录生成烘焙——游戏侧不维护皮肤发布时间，活动/婚纱皮无上架记录排后面，初始立绘殿后，是数据边界内的安置而非伪精确），「名称」按目录名称序；切档持久化。
- 状态触发面板对齐游戏舰船档案页：按钮清单按游戏词条表（`character_voice`）与台词数据筛选烘焙为 `profile.json`，主界面词条按台词数截断、差分 Ex 按钮齐全；未烘焙时回退为动作组清单。
- 设置面板提供四档渲染画质（标准/高清/超清/极致，滑条松手提交、原地秒切）：渲染分辨率倍率与超采样、Cubism 遮罩缓冲、各向异性过滤与 mipmap 随档联动，均受 GPU 上限自动收敛；默认高清。
- 动作库补丁对齐游戏本体运行时语义：曲线目标分组序归一、参数落笔去钳位（游戏直写原值，越出 moc3 量程的值是合法姿态）。
- 舞台恒定锁 60fps 对齐游戏节拍（闸值取 63 绕开 pixi v6 节流的整数毫秒截断）；`pixi-live2d-display` 与动作库补丁走挂载链异步 chunk，主包（目录页首载）不含 L2D 库。
- 帧耗时剖析随调试面板内置（模型求值/内核重建/渲染/参数机/提示层/HUD 六段每帧毫秒读数），每帧读数组装仅在调试面板在场时进行，交互点提示层带量化签名跳重画——普通游玩态每帧只剩模型求值与渲染。
- `idle` 动作支持先切换变体再播放，适用于用背景网格切换待机摆位的皮肤；被新动作顶掉的旧反应不会遗留「播放中」状态。
- `src/stage/` 负责皮肤类型无关的舞台共享层（挂载分流、揭幕、手势、取景），`src/l2d/`、`src/spine/` 与 `src/image/` 是三条平行的皮肤链（L2D / ani / 纯静态立绘），拖拽参数机与交互状态机（`src/l2d/dragmachine/`、`src/l2d/interaction/`）属 L2D 语义；详细还原规则以 docs/unpack.md 为准（下方各表为文件级锚点）。
- ani（spine）皮肤走独立挂载链（spine 4.3 → 官方 4.1 JSON，pixi-spine all-4.1），贴图按直通 alpha 渲染（4.x 导出实测，atlas 文本的 `pma:` 假声明剥离）；拖拽交互对齐游戏 SpinePainting 状态机（`ship_drag_datas` 烘焙为 `dragData`，hit_area 白名单 + 触区可见性门控后按 Unity 射线口径分发）；提取与烘焙见 docs/unpack.md 3.4 节。
- 双形态皮肤（L2D 与 ani 并存，或 ani↔ani 两段动态皮肤）提供游戏同款「动态立绘开关 + 形态段位」：开关控制动态/静态（关 = 当前形态侧的静态退化立绘，两套退化各随其动态形态烘焙），段位在两条动态形态间切换（切换动画由独立的 changeskin 转场覆盖层播放，事件驱动换挂与换入时机），拉取链对配对条目整组拉取；实现细节与已知限制见 docs/unpack.md 3.5 节（语义见 changeskin.md）。
- 纯静态立绘（painting 类别，9.8 散件拼装格式）走独立挂载链：散件 mesh 重组 + 档案页背景独立垫底（恒 cover，不吃取景注入）+ 表情差分（脸槽点击循环，状态面板词条按 `ship_skin_expression` 表换脸），取景 = 根摆位缩放 + 居中（有意不同于游戏内的偏移定位：查看器状态面板悬浮不占位），作为动态皮肤的可选形态（默认仍动态）；详见 docs/unpack.md 3.6 节（机制见 static-image.md）。
- 未烘焙 `l2d.json` 的皮肤仍可加载，但会跳过参数机层，退回基础交互路径。
- 未烘焙 `profile.json` 的皮肤状态触发面板回退为动作组清单，不影响加载与交互。
- 档案页「获取」词条的解锁演出自动烘焙：profile.json 带 `unlock` 词条的皮肤自动拉取 `originsource/cpk/unlock_<id>.cpk`，按 libcri 解密算法还原为 MPEG-2 裸流并经 ffmpeg-static 转码为 `<painting>.video.mp4`，词条点击全屏播放（游戏 ShipProfileScene.PlayCpkMovie 同语义）；设备离线或缺包时词条照常出、点击 no-op。算法与容器口径见 docs/unpack.md 3.7 节（解密链见 cpk-usm.md）。

## 仓库布局

```
scripts/              # 提取脚本：update.js（目录一键更新）、pull_bundles.js（资源拉取 + 数据表/scripts64 拉取）、clear.js（缓存清理）、extract.js + extract/（解包重组并烘焙交互配置、词条清单与 fades.json）、gen_catalog.js（皮肤目录生成）；adb/（adb Connect 连接层：命令执行、设备发现、多端口同设备去重）；lua/（设备直解 Lua 域：scripts64/luachunk/sharecfg 解码链、luaText 规范文本渲染、lua.js 规范表解析器、sources.js 数据源 I/O、lzma.js 自研 LZMA 解码）；pull_cs.js / disasm.js 为逆向期 C# 语义核对（使用流程不需要）
tools/adb/            # Android 平台工具（Apache 2.0，NOTICE 随目录分发）
tools/Il2CppDumper/   # 游戏 C# 程序集 dump 工具（MIT，逆向期参考，仅保留 x64 主程序与 config.json）
models/               # 导出的标准 Cubism 模型（moc3 v4/v5），按 <角色>/<皮肤id> 两级目录组织（不入库）；changeskin/ 顶级目录例外，存放双形态换装转场覆盖层（跨皮肤共享，不入侧栏）
src/                  # Vue 前端（图鉴 + 舞台 + 交互层）
├── catalog.js        # 皮肤清单与目录（MODELS/CATALOG，唯一带 Vue 依赖的模块）
├── components/       # UI：stage/（Stage 双类型通用舞台壳 + ctx 装配 + 生命周期）、hud/（HUD 面板：壳 + 工具排 + 折叠组壳 + 6 面板组 + 共享样式）、sidebar/（SkinTab/StateTab 侧栏 + 筛选/排序状态 + 缩略图回退）
├── stage/            # 皮肤类型无关的舞台共享层（普通模块 + ctx 对象，不依赖 vue）：mount（挂载总入口，按 url 分流两条皮肤链）、reveal（揭幕时序）、gestures（指针手势）、camera（取景）、clickEffect（触点涟漪）
├── l2d/              # L2D 皮肤链：mount/（挂载链 + 诊断）、motion/（动作库补丁、播放 API、曲线差分）、hud/（每帧读数、参数注入）、fx/（氛围层、调色板、誓约戒指）、dragmachine/（拖拽参数机）、interaction/（交互状态机）
├── spine/            # spine 皮肤链：mount/（挂载链 + 取景几何 + 停格诊断）、interaction（触区交互状态机）、expressions（表情覆盖层）、changeskin（双形态换装转场覆盖层）
├── image/            # 静态立绘皮肤链：mount/（Sprite 挂载 + contain 取景 + 表情差分点击循环）
└── platform/         # 资源寻址（皮肤目录、changeskin 覆盖层 URL）
```

`.tmp/` 为管线工作目录（gitignore），由脚本按需自动创建：`pull_bundles.js` 建 `.tmp/bundles/`（含 scripts64 与 sharecfgdata 数据表）与 `.tmp/luabuilds/` 解包缓存；侧栏缩略图链落 `.tmp/thumbs/`（dock 卡解码产物）与 `.tmp/apk-icon-index.json`（装机 APK dock 卡清单）。

## 查看器运行时（src/stage/ + src/l2d/ + src/spine/）

src/stage/ 是皮肤类型无关的舞台共享层，不 import 任何类型目录；src/l2d/、src/spine/ 与 src/image/ 是三条平行的皮肤链（mesh 命中由 l2d 挂载链经 ctx.meshHitTest 注入给手势层，spine 走 ctx.spineInteract 分支，image 无交互全旁路）。

构建产物分层：L2D 库（pixi-live2d-display）与动作库补丁只在挂载链异步 chunk（补丁由 stageLifecycle.mount 动态 import 安装）；主包可达的路由层不得静态 import 该库——MotionPriority 档位常量本地化在 l2d/motion/priority.js（值与库枚举对齐）。spine 库（@pixi-spine）同样只在 spine 链 chunk。

**舞台共享层（src/stage/）**

| 逻辑 | 位置 |
|---|---|
| 挂载总入口（url 后缀分流：.spine.json→spine 链、.image.json→静态立绘链，三条链均动态 import；收尾挂帧耗时剖析） | mount.js `mountModel()` |
| 帧耗时剖析（按子系统拆每帧 CPU 毫秒，EMA 平滑；包装模型 update/draw 与 renderer.render，读数进 HUD 调试面板） | frameStats.js `createFrameStats()` → `attach()` / `wrapRenderer()`；ticker 三段分段计时在 l2d/hud/index.js `createTickerCallback()` |
| 画布尺寸手动接管（不用 pixi resizeTo，ResizeObserver 事件 200ms 节流 + 静默收尾，重建与 fitModel 同拍） | stageLifecycle.js `scheduleCanvasResize()` / `resizeCanvas()` |
| 揭幕时序（形态切换闸门等待循环 + 两帧后揭幕序列，两链共用） | reveal.js `waitRevealGate()` / `scheduleReveal()` |
| 拖拽视线跟随与手势分发（mesh 命中消费 ctx.meshHitTest 注入） | gestures.js `createGestures()` → `followGaze()` / `resetGaze()` / `machineZonesAt()` |
| 相机取景与锚点（游戏三层取景链 + 按宽适配 + userView 三轴、spine/image 分支转发，语义见 runtime.md 取景节） | camera.js `createCamera()` → `fitModel()` / `measureScene()` / `pickAnchorX()` |
| 触点涟漪（游戏 ui/clickeffect 同构，类型无关） | clickEffect.js `createClickEffect()` → `spawn()` / `updateParticle()` |

**L2D 皮肤链（src/l2d/）**

| 逻辑 | 位置 |
|---|---|
| L2D 挂载链（时序令牌、复位缓动登记、Breath 移除、trackMotionStart 补账、编排器装配、入口 idle、ctx.meshHitTest 登记） | mount/l2dMount.js `mountL2dModel()` |
| 挂载内嵌诊断（锚点元凶自动取证、60 帧探针） | mount/diagnostics.js `maybeAnchorSweep()` / `installFrameProbe()` |
| 动作播放、动作变体切换、就地复位 | motion/actions.js `createActions()` → `playMotion()` / `resetInteraction()` / `handleHitAreas()` |
| 誓约戒指（Paramring 逐帧写） | fx/ring.js `RING_PARAM` / `createOathRing()` |
| 调色板 keyform 颜色动画 | fx/palette.js `installPalette()`；渲染补丁 fx/colorPatches.js `installColorPatch()` |
| effect 组常驻氛围层（贝塞尔曲线采样叠加） | fx/ambient.js `loadAmbient()` / `sampleCurve()` |
| 曲线目标序归一化（混排修复的运行时侧） | motion/patches.js `normalizeCurveTargetOrder()` / `installMotionPatches()` |
| 参数覆写层 | hud/paramOverride.js `createParamOverride()` |
| HUD 数据侧（含取景三轴注入 view 组） | hud/index.js `createTickerCallback()` → `motionDiffReadout()` / `overrideReadout()` / `paramListReadout()` / `view`；差分采样 motion/diff.js `diffMotion()` |

**spine 皮肤链（src/spine/）**

| 逻辑 | 位置 |
|---|---|
| Ani（spine）皮肤挂载链（皮肤激活、分层预制体、宿主钩子） | mount/spineMount.js `mountSpineModel()` / `applySkin()` / `startPart()` |
| spine 取景几何（hitArea 优先 → 内容分位数框 → 全包围盒） | mount/spineFit.js `fitSpine()` / `attachmentBoxes()` |
| 挂载内嵌诊断（停格取证看门狗） | mount/diagnostics.js `installSpineFreezeWatchdog()` |

**静态立绘链（src/image/）**

| 逻辑 | 位置 |
|---|---|
| 纯静态立绘挂载（Sprite 呈现、contain 拟合、表情叠层与点击循环、ctx._imageFit 登记、换挂帧杀手纪律） | mount/imageMount.js `mountImageModel()` / `fitImage()` / `installFaceCycle()` |

## 交互层（src/l2d/dragmachine/ + src/l2d/interaction/）

| 逻辑 | 位置 |
|---|---|
| 单台参数机壳（构造器、状态契约表、状态属主方法） | dragmachine/machine.js `DragMachine`（契约表在文件头） |
| 触发链路（冷却、点击判定触发、联动事件、type 12 扩展门） | dragmachine/machineTrigger.js `triggerAble()` / `applyClickTrigger()` / `applyTrigger()` / `onListenerEvent()` |
| 指针事件（startDrag/onDrag/stopDrag、档位吸附） | dragmachine/machinePointer.js `onDown()` / `onMove()` / `onUp()` / `updatePartsSnap()` |
| 每帧步进与查询（平滑趋近、relation 联动求值、interactable） | dragmachine/machineStep.js `step()` / `updateRelations()` / `interactable()` |
| 数学件与阈值（SmoothDamp、fixRange） | dragmachine/math.js `smoothDamp()` / `fixRange()` |
| 编排器壳（路由面、指针分发、按压锁、白名单检查、复位） | dragmachine/orchestrator.js `DragOrchestrator` / `loadL2dConfig()` |
| 播放路由（activeData 应用、idle 变体切换、播放状态回报） | dragmachine/playRoute.js `onActionApply()` / `applyActiveData()` / `noteMotionStart()` |
| 下棋小游戏（type 15/16 棋局） | dragmachine/chess.js `xiaqiClick()` / `xiaqiCheckFinish()` |
| 机器参数图层（Override/Additive/Multiply 两阶段叠加） | dragmachine/layers.js `layerEntries()` / `restoreLayer()` / `applyLayer()` |
| HUD 读数聚合 | dragmachine/readouts.js `gateInfo()` / `hudInfo()` |
| 触发处理器分发 | dragmachine/triggers.js `TRIGGER_HANDLERS` |
| 交互运行时（挂起动作结算、表外补账、平滑复位） | interaction/runtime.js `loadInteraction()` → `trackMotionStart()` / `applyEnd()` / `beginSmoothReset()` |
| 分区命中（网格三角形逐点判定、边界环提取） | interaction/hitTest.js `meshHitTest()` / `boundaryEdges()` / `boundaryLoops()` |
| 交互点提示层（工厂壳 + 逐分区绘制） | interaction/hints/index.js `createInteractionHints()` |
| 提示点路由（命中胜者、露出点重定位） | interaction/hints/route.js `routeWinner()` / `resolveRoute()`；几何件 hints/geometry.js；标签 hints/labels.js |
| 判定引导环（type 11 扫描动效） | interaction/hints/judgeRings.js `createJudgeRings()` |
| 锚点元凶扫描（诊断） | interaction/hints/anchorSweep.js `anchorCulpritSweep()` |
| 皮肤目录与模型清单（唯一 Vue 依赖模块；MODELS 条目 staticUrl = 动态皮肤共存的静态产物 url） | src/catalog.js `MODELS` / `CATALOG` / `loadCatalog()` / `CAMP_LABELS` / `TRIGGER_LABELS` |

## 前端界面

- App.vue 总入口（形态状态 = dynamicOn + formSide 双正交量，setDynamic/setSide/curtainSwap 编排：动态关走黑幕换挂，语义见 changeskin.md 动态立绘开关节）；components/stage/（Stage.vue 多类型通用舞台壳 + stageContext.js ctx 工厂 + stageLifecycle.js pixi 装配/销毁 + usePersistedFlag.js 持久化开关）；components/FormToggle.vue 形态段位 + 动态立绘滑块组合控件；components/hud/（HudPanel.vue 面板壳 + Toolbar.vue 工具排 + GroupSection.vue 折叠组壳 + groups/ 六面板组 + panelGroups.js 分组开合持久化 + panel.css 共享样式）；components/sidebar/（SkinTab.vue 皮肤页，**窗口化渲染**：只挂视口切片 ±2 行、上下占位行撑滚动距离，行几何按真实网格测量，ScrollBar `viewport` 事件驱动窗口推进——全量目录 2500 条不再整列上 DOM + useSkinFilters.js 筛选状态 + StateTab.vue 状态页 + ScrollBar.vue）；components/PullDialog.vue 拉取浮层。

## 提取与工具链（scripts/）

| 逻辑 | 位置 |
|---|---|
| 提取/烘焙主脚本 | extract.js（用法见 docs/unpack.md）；内存编排入口 extract/api.js `extractSkin()`（L2D 分支实现在 l2d/extract.js `extractL2d()`） |
| bundle 解包、哈希死绑定、层级构建 | scripts/extract/core/bundle.js `loadBundle()` / `resolveHashBindings()` / `buildHierarchy()` |
| lua 模板解析（offset/位移表与机器条目解耦等约定见 extract.md） | 规范表解析与共享读取器 scripts/lua/lua.js `readAllSkinTemplates()` / `readTableById()` / `readCharacterVoice()` / `findDefaultSkinId()` / `tierText()`；l2d.json 烘焙 scripts/extract/l2d/l2dBake.js `bakeL2dFromSources()` / `parseShipL2d()` / `readMainuiShift()` / `idleIndex()` |
| moc3 参数节表 | scripts/extract/l2d/moc3.js `moc3ParamTables()` |
| 动作转换（流式帧、常量段、分组） | scripts/extract/l2d/motion3.js `convertClip()` / `constantKeys()` / `denseKeys()` / `clipGroup()`；交互状态首末值 scripts/extract/l2d/motionState.js `clipBoundaryState()` / `clipEvents()` |
| physics Normalization 注入 | scripts/extract/l2d/physics.js `injectPhysicsNormalization()` |
| ASTC 直解与 PNG 编码（flip 选项定翻转口径） | scripts/extract/core/texture.js `decodeAstcTexture()` / scripts/extract/core/png.js `encodePng()` |
| spine .skel 二进制解析与 4.1 JSON 转换（方言与修补见 spine.md） | 读取原语 scripts/extract/spine/skel/reader.js `SkelReader()`；骨架结构段 spine/skel/parse.js `parseSkel()`；动画时间轴段 spine/skel/animation.js `readAnimation()`；JSON 转换 spine/skel/json41.js `toSpine41Json()` / `weightedJson()` / `describeSkel()` |
| spine 皮肤烘焙（双 bundle、变体表、产物布局） | scripts/extract/spine/bake.js `isSpineBundle()` / `bakeSpine()` / `resolveComposition()`；取景与触区几何 spine/geometry.js `cameraCoverRects()` / `resolveHitAreaRects()` |
| 静态立绘烘焙（散件拼装/直出双形态、face 槽位、背景合成） | scripts/extract/image/bake.js `isImagePrefab()` / `bakeImageFromPrefab()` / `isImageBundle()` / `bakeImage()`；mesh 拼装核 image/mesh.js `decodeMesh()` / `rasterizeMeshLayer()` / `compositeLayers()` |
| animator 路由与 fades 表 | scripts/extract/l2d/animator.js `animatorRouting()` / `animatorFades()` |
| 客户端拉取 | pull_bundles.js（资源 + scripts64/数据表）/ pull_cs.js（原理见 docs/azurlane.md 与 docs/unlua.md） |
| dev server 白名单与单任务槽 | scripts/dev/api.js、scripts/dev/models.js |

## 测试

- `npm test` → scripts/tests/run_all.mjs；unit/ 单测、probe/ 真引擎探针、helpers/ 公共件、asset/ 测试资产。编写要求见 testing.md。

## 资产边界

- 仓库零游戏资产：模型在根目录 models/（dev 中间件伺服，不在 public/）；public/ 下自绘资源（如 effects/click/click.png）属查看器自有资产；版权条款见 README。
- tools/ 内为随仓库分发的第三方工具（adb、Il2CppDumper），非本项目代码。
