# L2D 运行时语义

数据源依据：游戏 C# dump + live2d.lua 控制层。改运行时行为前先对照这两处，不要凭引擎直觉推断——查看器以游戏本体行为为准。

## 挂载与复位

- 挂载入口是硬切：Unity entry state 无转场时长，首支 idle 以 fadeIn=0 起播，揭幕后恢复表值（mount/l2dMount.js `mountL2dModel()`）。
- 加载链 QoS：fades/interaction/profile/l2d.json 四份元数据在 `dataBatch` 里与 `Live2DModel.from` 并行预取（l2dMount.js，原串行白叠 4 次网络往返）；main.js 挂载不等全量目录——清单（KB 级，定舞台默认皮肤）到位即挂，目录（600KB 级）后台响应式填充侧栏。加载耗时基线：localhost 揭幕 ~2.7s，其中模型本体 ~0.5s；[perf] 时间线埋点在 main.js / stageLifecycle / l2dMount / reveal 各一行（页面时点同轴）。
- 冷启动贴图逐帧预上传：refresh 首挂没有旧模型的换出窗口可摊，reveal.js `startTexturePreupload()` 从模型就绪起逐帧 `updateTexture` 传一张，避免揭幕首帧全量 texImage2D（4096 级 ×3 张是单帧几十毫秒的大坑）；`__preuploaded` 标记供 `waitRevealGate()` 去重（形态切换时两条上传通路并存）。
- auto-idle 的 motionStart 早于 runtime 创建会被错过，节点滞留默认值后门控拦死触点——mount/l2dMount.js `mountL2dModel()` 末尾向 motionManager.state 补 `trackMotionStart()`（约 121 行）。
- 游戏重置语义 = 就地复位（出屏 0.3s + 动画机 5 倍速、清存档重播 idle，不重建模型）；查看器主路径在 motion/actions.js `resetInteraction()`，不要加 remount 钩子。
- 复位缓动会污染引擎混合基线导致起播闪变；interaction/runtime.js `beginSmoothReset()` 对由新动作驱动的参数做了豁免（第 3 参 `extraExemptIdx` 另收机器属主参数集，见参数写入节），改动前先看该处。
- 「重置交互」复原部件透明度：挂载时快照 `coreModel._partOpacities`（mount/l2dMount.js `mountL2dModel()`），复位时写回（motion/actions.js `resetInteraction()`）——被 PartOpacity 曲线隐藏过的服装/配件不再滞留隐藏。

## 参数写入

- 框架 setParameterValue* 会钳位到参数量程，游戏是直写原值；越界曲线值是合法姿态（如小臂 55 > 量程 30）。去钳位补丁已落地，探针要复现须直写 coreModel 数组。
- 写参数前先 grep 该参数在 motions 里是否为常量曲线：全动作常量 0 的烘焙副本会让一次性基值写被吃掉，须登记式逐帧覆盖（ring.js `createOathRing()` 的 Paramring 即此写法，挂在 afterMotionUpdate，effect 挂载在后则 effect 赢）。
- Core 5.1 开关参数值变一次即永久切换关键形态分支（如 Param57 小臂分支），复位不解吸；做参数扫描须重建基线 + noop 自查。
- 机器参数图层走 dragmachine/layers.js：mode 1=Override 直写、2=Additive 叠加、3=Multiply 相乘，relation 联动参数随后写入。
- 机器叠加层**按机器入层**（layers.js `machineInPlay()` + machine.js `layerDirty`）：本机参数值**或目标值**离开起步值 / 拖拽按压中 / 联动值离开初值，之一即落笔，会话内保持、resetAll 清。值/目标离开起步值即恒入层（初值三者相等，交互后才分化）是穿脱保留的关键：开关参数（target_focus 等）切换后图层持续逐帧覆盖，换动作起播时该参数不被复位缓动抹掉。依据：游戏 C# `Live2dChar.LateUpdate` 只在 `ignoreReact==1` 应用 `_CustomParameterDic`（反汇编 off 0x3AA3F9C），AddParameterValue 是登记式逐帧覆盖语义——lua 聚合是全局形态（任一机器按压/变体命中即全量应用）——但设备上因各机器值与存档重合而不显形；查看器干净态照搬全局形态会把「点无关触点 → 其余机器参数被钉到起步值」显形为姿态翻转（nuomandi_2 实测连续定案）。
- **换动作不抹穿脱态**：motionStart 换挂的复位缓动对机器属主参数整体豁免（mount/l2dMount.js motionStart 钩子传 `orch.layerParamIdxSet()` 给 `beginSmoothReset()` 第 3 参）——丝袜等瞬切穿脱组件播放其他动作时不再被缓动复位隐藏（动作曲线覆写机器参数时由图层按 Override 逐帧赢回）；显式「重置交互」（actions.js `resetInteraction()`）不豁免，仍经 resetAll 归 startValue。
- **首按捕获**（machinePointer.js `captureFromModel()`）：干净态机器首次 onDown 时值/目标/拖拽基准改从模型当前值取。配置起步值与泊车位不一致的机器（nuomandi_2 touch_drag9/10 起步 0、泊位 1）首次接管若按起步值落笔会瞬跳、不跟手；设备因存档值≈泊车位无此跳变，此处对齐。复位后重新 pristine 再捕获。
- 泊车位常量曲线是**原始资产**：idle 家族给机器参数烘常量泊车位（idle 泊 1、main_1/login/mail 泊 0），已对原始 Unity AnimationClip 绑定核实（`Parameters/touch_dragN` 曲线真实存在，inventory.json + 层级 CRC 撞库可复核）。闸关时模型整体显示动作泊车位。
- 反应路径（摸头/摸身）与机器层无关，闸关照常播放；触摸类动作 clip 自烘的机器参数泊车位（touch_head/body 泊 0）在动作期间生效、播完回 idle 泊位——原始资产行为，非污染。
- ParamArmL_RE* 家族 = 左臂形态分支开关（moc 默认全 1、按 idle 变体取 0/1），纯动作驱动，非机器层；HUD 见其恒 1 属正常泊位。

## 视线与呼吸

- 视线按住才跟随、松手回正：stage/gestures.js `followGaze()` / `resetGaze()`；张臂姿态只在按住拖拽期间成立，不要改回不回零。
- 库默认的 CubismBreath 是引擎私货，游戏 C# 无 Breath 层，mount/l2dMount.js `mountL2dModel()` 已整层移除，勿加回。

## 取景（主页 L2D 三层链）

- 游戏取景 = Live2DPainting（live2d_offset[1..3] 位移、[4] 根缩放默认 52）+ 主页容器两级位移 + CanvasScaler 按宽适配；stage/camera.js `fitModel()` 游戏路径实现全链，无 l2d.json 的皮肤退回 ROI 拟合。
- 容器位移（mellow 主题，NewMainScene 默认，mainpaintingview.lua `AdjustPosition` 两级叠加）：painting 根 _tf 按 meshImageShift、l2dContainer 按 l2dShift。三层合计：ship_skin_newmainui_shift 表皮肤 = l2d_shift − (145, 10)；表外 = (0, −10)。l2d_shift[4] 的容器缩放游戏 AdjustPosition 未消费，不实现。
- 半身像名单皮肤（biaoqiang/z23/lafei/lingbo/mingshi/xuefeng，MainPaintingShift.IsLimitYPos）：容器 y 被半身公式覆盖，合计 y = −10 − 屏幕pt高/2 + 325，屏幕pt高 = 1334·视口高/宽（随宽高比变，游戏 AddScreenChangeTimer 轮询重算同语义）。
- 屏幕适配 = CanvasScaler 按宽：可见画布宽恒 1334pt、高随视口宽高比伸缩；16:9 与按高模式重合，故 16:9 下校准过的取景不受影响。证据：半身像皮肤按屏幕尺寸重算 rect.height（按高适配下 rect.height 恒定无需重算）。
- 拖拽标定按宽：dragScale = 1920/(视口宽·fill)（offset_x/y 以游戏屏幕像素计；16:9 下与按高标定同值）。

## 门控与播放

- canPlay 前置条件须 moc 默认值可满足：默认给不出的「起播=1」是姿态顺带值而非门控（ougen_8 基础反应全灭根因）。
- C# 反应路径不收机器分区；touch_special 走 C# 反应路径。
- 触发点选取：GetDragPart 名单序最大者胜，GetTouchPart 最小者胜；联动层 kind1 相对 / kind2 绝对（triggers.js `TRIGGER_HANDLERS`）。
- "idle" 动作名恒放行、无引擎回落（motion/actions.js `idleGroupIndex()`）；游戏无输入推进 idle 变体的机制尚未定位。
- 状态触发面板的组白名单 = `AMBIENT_GROUPS`（只排 effect），不再排除 idle/touch_idle/touch_drag——触发开关不只驱动动作还驱动语音，无可播动作的组点击即 no-op（App.vue）。

## 引擎一致性

真引擎与裸曲线有四处合法分歧：物理输出、结尾淡出、混合期、一帧延迟。自建测试引擎须带 fades 表（fades 表来源 scripts/extract/l2d/animator.js `animatorFades()`），否则结论不可信。

- pixi v6 事件管线失效，涉及原生事件的监听均经替代通道实现（stage/gestures.js / stage/clickEffect.js 自持 pointer 监听）。
- pixi v6 ticker 节流整毫秒截断与锁帧 63 推导、双 ticker 架构（模型 update 在 Ticker.shared / 渲染在 app.ticker）见 traps.md「渲染 / 舞台类」节。
- 交互点提示层（interaction/hints/index.js）：游戏风格呼吸圆点 + 范围框（网格判定范围绿框 = CubismRaycaster 判定几何）默认显示，工具栏「范围框」开关整体隐藏（工厂第 5 参 `getFrames`，stageLifecycle 接线）；dotLost（出画/被盖且画布内采不到落脚点）藏点与标签、框照画——诊断语义。
- HUD 每帧开销闸：调试与注入面板双关时 `createTickerCallback` 跳过 hud.value 组装与全参数拷贝（l2d/hud/index.js，stageLifecycle 传 isDebugVisible/isInjectVisible）；motionJsonCache 按模型清空，clip 名跨皮肤复用不撞缓存。
- HUD 差分面板中，物理输出口与 effect 组的差分行是合法噪声，非缺陷信号（l2d/hud/index.js `motionDiffReadout()`）。
- HUD 取景三轴（zoom/offX/offY）：l2d/hud/index.js `view` 组 set(patch) 写 ctx.userView 并触发 stage/camera.js `fitModel()` 重适配，L2D 与 spine 通用（spine 经 `ctx._spineFit` 转发）；zoom 乘适配系数、offX/offY 按视口宽高比例平移。
- HUD 差分采样钩子挂在 Live2D internalModel 上，spine 皮肤整段跳过（l2d/hud/index.js）。
- stage/gestures.js 对 spine 的旁路：followGaze/resetGaze 走可选链，onPointerUp 命中段无 internalModel 直接 return——Ani 类无网格命中层，松手交互到此为止。

## 每帧开销与节流

- 帧耗时剖析器 stage/frameStats.js：包装 L2D internalModel.update/draw、spine 各分区 update（分层预制体逐分区包）与 renderer.render，EMA 平滑（α=0.1）；换挂由 mount.js `mountModel()` 收尾 `attach()` 重挂新模型。ticker 三段（参数机/提示层/HUD 组装）在 l2d/hud/index.js `createTickerCallback()` 内分段计时。读数在 HUD 调试面板首行（模/内/渲/机/示/板）。测量口径：L2D 的 modelMs 落在渲染 pass 内（Live2DModel.update 只累加 deltaTime，真更新在 _render 里），spine 的 update 由 updateTransform 调起同在渲染 pass——renderMs 含模型成本，看「模型」项要单独读。
- HUD 读数组装门控：`createTickerCallback(ctx, getHudVisible)`，第二参 = 调试/注入面板任一开（stageLifecycle 传入）。面板全关时每帧跳过结构化组装（paramList 全参数快照等纯读数开销，上百对象/帧），参数机 step 与提示层 update 照常；paramOverride 落笔（beforeModelUpdate 钩子内）不受门控——面板只是读数视图。锚点自动取证（mount/diagnostics.js `maybeAnchorSweep()`）改读 ctx._hintsRead（提示层每帧返回值），不依赖面板开着，但取证只在调试面板开时有逐分区读数。
- 提示层减负（interaction/hints/index.js）：工厂末参 getDense = 调试消费方在场——关时不可交互分区不读网格顶点、不产 dotReads（每帧最大头的几何开销），可交互分区的点与框照画；Graphics 量化几何签名（实例属性 chk，整型坐标累计），签名不变跳过 clear+重描（呼吸亚像素形变被吸收；点圈与描边按同一整型坐标落笔保证「签名相同=画面相同」）；路由缓存按画布尺寸失配时静默 150ms 后一次清空（routeResetTimer），拖拽窗口期间旧路由位置短暂陈旧属可接受。
- 画布尺寸手动接管（stageLifecycle.js `scheduleCanvasResize()`）：不用 pixi resizeTo——它挂 window resize 监听按 rAF 节流，拖拽窗口时每帧 renderer.resize（帧缓冲 + MSAA renderbuffer 按分辨率全量重建），是拉伸窗口卡死的大头。ResizeObserver 事件压到 200ms 一次 + 事件停止后收尾一次，`resizeCanvas()` 同拍 fitModel；画质切档（applyResolution）走同一路径。
- 恒锁帧 63（`applyFrameLock()`，无配置项，挂载即生效）：对齐游戏本体 Unity 60fps 节拍，app.ticker 与 Ticker.shared 一起盖。闸值取 63 不是 60——pixi v6 节流先对帧间隔整毫秒截断（`delta | 0`）再与 1000/maxFPS 比对，60 的门槛 16.67ms 在 60Hz 下被 16ms 恒拒（掉 30fps）、120Hz 下 40fps；63 门槛 15.87ms 让 60/120Hz 每帧 rAF 过闸（表现仍 60）、144Hz 收敛 48。mobile 分支同修但保留开关形态（l2d.lockFrame 键），合流时手工合。

## 渲染画质档位（stage/stageQuality.js，设置面板滑条）

- 四档预设 standard/high（默认）/ultra/extreme（localStorage `stage.quality`，模块级单例为唯一事实源，Stage.vue 的 ref 经 `setQuality()` 与之镜像——挂载链读模块，不要另立持久化源）。预设：渲染分辨率 = dpr × 档位倍率（1/1/1.5/2），受档位上限（4/4/4.5/5）与 GPU `MAX_RENDERBUFFER_SIZE / 视口长边` 双重钳制；Cubism 遮罩缓冲 512/1024/2048/2048；各向异性 0/8/16/16；mipmap POW2/ON/ON/ON。
- 切档**原地刷新**（stageLifecycle.js `applyQuality()`：分辨率 + 遮罩缓冲 + 已挂贴图过滤，三条挂载链覆盖——L2D `model.textures`、spine 图集页经 `ctx._spineTextures`、静态链 `imageMount.js loadTexture()` 统一入口），无 remount 分支（桌面贴图提取期已烘 PNG，无移动端 ASTC 直通/解码边界）。
- pixi 6.5.10 坑：`BaseTexture.mipmap` 是带 setter 的属性（赋值自动 `dirtyStyleId++`），**`anisotropicLevel` 是裸属性**——只改各向异性不标脏的话 `TextureSystem` 永不重应用样式（bind 时按 `dirtyStyleId` 判）；`applyTextureQuality()` 已手动标脏，动这段先读该函数注释。
- 遮罩缓冲升级调 pixi-live2d-display `setClippingMaskBufferSize`（重建 `_clippingManager`，`renderer.gl` 已就位须补调 `setGL`；gl 未就位时首帧 `startUp` 自然接上）。切档诊断走 console `[quality]` 行（dpr/resolution/buffer/遮罩/贴图刷新数）。
- 桌面比移动端（mobile 分支三档版）多：extreme 2× 超采样、遮罩 2048、默认即高清；mobile 版的 remount/ASTC 纹理缓存钩子一概不引入，两套预设表有意分叉（键名也不同），日后 mobile→main 合流时以桌面版为准手工合。
