# 提取管线

提取/烘焙链路为纯 Node 工具链：`extract.js` + `scripts/extract/`。用法与产物以 docs/unpack.md 为准，游戏资源格式原理见 docs/azurlane.md。

## 格式要点

- Unity bundle 解包、ASTC 纹理直解、typetree 解析均在 scripts/extract/（core/bundle.js、core/texture.js）；typetree 整数字段一律 BigInt（int64），比较时注意类型。
- core/bundle.js `loadBundle()`：readFileSync 结果必须包一层 `new Uint8Array(buffer)` 拷出精确 ArrayBuffer——小文件走 8KB Buffer 池，直接传 Buffer 时 unityfs-js 取 `source.buffer` 带池内偏移，解析出 undefined。
- 提取日志里 unityfs-js 的 `While parsing type <X>: Range error` 是空警报：读取入口先触摸强类型类（旧 Unity 字段序硬编码）失败被其内部 catch，随即走按 typetree 通用解析成功——新旧客户端 bundle 均如此，数据无损，无需处理。
- texture.js `decodeAstcTexture()`：flip 默认 true 出标准 top-down PNG，flip=false 保留 Unity 自底向上原始行序（spine atlas 用 top-down，两解码路径须统一翻转口径，见 spine.md）。
- moc3 版本字节 1/2（Cubism 3 世代）与 4/5 节表完全同构：头部 0x40 起递增 u32 节偏移表，表[51/52/53] = max/min/defaults 三张 n_f32（仅节表项数不同：81/101/102 vs 117~149），`moc3ParamTables()` 全版本放行。对账基准 = 捆绑 Core 的 `model.parameters.{maximumValues,minimumValues,defaultValues}`（tests/helpers/cubism.mjs 可在 Node 直读），全量回归在 asset/test_moc3_params.mjs（21 模型 × 3 表逐字段 0 分歧）。版本字节 3（Cubism 4.0）无样本未开放。
- bundle 内中文文本是 GBK 编码，读字符串时需转码。
- 9.8 客户端（0.0.1701）把 UnityFS 头与 SerializedFile 头的引擎版本串蓄意抹成 `0.0.0`（旧包 2022.3.51f1/62f3）——容器格式未变（fmt 8 / SFile v22 / typetree 内嵌），纯反逆向清洗。spine 全链切 4.3 见 spine.md；设备侧 ani bundle 全量重导出，存量 3.8 产物需重提取。
- 设备侧目录契约经 9.8 实测未变：`files/AssetBundles/{live2d,spinepainting,changeskin,painting,paintingface,bg}/` + hashes.csv / hashes-live2d.csv / version-live2d.txt / hashes-painting.csv / dependencies、包名 com.bilibili.azurlane。changeskin/ 类别 pull_bundles 不支持，adb 直拉到 .tmp/bundles/（见 spine.md）。
- `sharecfgdata/*` 表文件 = 无容器头的 LuaJIT 变体记录流（C# `LuaConfDataReader` 拼 5B Header + 本体 + 26B Footer）：`{ [uleb size][proto record] }*` + 0 终止；四层自逆变换 = 记录头 4B 前缀异或链、字符串 payload `plain[i]=~(cipher[i]^i)`、BC 指令 `b1=~b1, b3^=i`、kn 变长整数。每记录 = 一条目的 proto，bc 是运行时构造指令流（非静态表常量，必须模拟执行）：主表常量 = 文件序最后一个 kgc tab（标量字段），表值字段由 TNEW+TSET\* 构造；kgc 反向索引（VM `kgc[-(B+1)]` = 文件序倒数第 B+1 项）；数据表仅用 12 个操作码（GETTAB/GETFIELD/KGC/TNEW/TSETS/TSETB/TSETV/KNUM/数字装载/UNM/RET/KPRI），value 标签 0/1/2 = nil/false/true。正式解码器 `scripts/lua/sharecfg.js`（`decodeSharecfg(bin)` → Map<id,表>），三张表全量对账参考明文通过；完整规格与 op 表见 docs/unlua.md。表文本 UTF-8；GBK 约束不适用本类文件。
- 设备侧 sharecfgdata bundle 在 `/sdcard/Android/data/com.bilibili.azurlane/files/AssetBundles/sharecfgdata/`；`pull_bundles.js --index` 将 `ship_skin_template` + `ship_data_statistics` 两表拉回 `.tmp/bundles/sharecfgdata/`（镜像设备布局，大小经 hashes.csv 对账，失败只警告）。**按名拉取/--all 也自动补齐烘焙数据源**（scripts64 + SHARECFG_TABLES，对账一致即跳过）——缓存 clear 后单皮肤拉取若缺源会烘出降级模型（无 l2d_offset → 取景回退被大背景件撑爆；无 profile.json → 词条面板空）。gen_catalog.js 数据源 = 设备直解（`decodeSharecfg` → `templatesFromSharecfg`/`campsFromSharecfg`/`charactersFromSharecfg`/`dockGroupsFromSharecfg`/`typesFromSharecfg`，statistics 一次解码四用：nationality 管阵营、name 管舰名、type 管舰种、group 全集管 dock 判据；Map 插入序保文件序故「同 painting 取首条」语义不变——dock 判据开启后撞名改为 statistics 在册条目优先），缺失/解码失败报错退出。这些转换纯函数与 `buildCatalog`（模板数组入参）都收编在 `scripts/catalog_core.js`（无 node:*，App 内目录重排共用；App 侧走 Lua 基线文本同源解析——statistics 文本经 `readCamps`/`readCharacters`/`readTypes`/`readDockGroups` 条目头切块解析出同构四表，dock 判据与阵营/舰名/舰种与桌面管线同语义）。
- **scripts64（脚本侧表载体）已破译**：设备 `files/AssetBundles/scripts64` = `DigitalSea.Scipio.www` 加密的 UnityFS v8（尾 4 字节 LE 尾长 key；主体 8 字节/块按块序 mod 4 轮换四路轮函数，delta `0xF90042FB`/sum `0x0DFF7A0A`/路 C 附加 c2=`0x06FFBD05`；密钥 = 静态字段 uint[19]，仅元素 0..3、13 参与；末块残余明文直通）。内层 = luabuilds TextAsset 群（47,153 个，布局 `[名长][名][nul][补齐][脚长][带头 LuaJIT dump]`）。解码链 `lua/scripts64.js`（解密+解包+提取，自研 lua/lzma.js 解 175MB 级数据块，与参考实现对真机包逐字节对账一致）+ `lua/luachunk.js`（剥 5B 头复用 sharecfg.js）。大常量表注意：KGC/GETTAB 用完整 16 位 D 做 kgc 反向索引，GETFIELD/TSETS 键只用低字节。`ship_skin_words.lua` 单记录混循环代码不可解也不需要（sharecfgdata 版本更新且已直解）。算法全规格见 docs/unlua.md 阶段四。
- **烘焙数据源（设备直解唯一源）**：`pull_bundles.js --index` 增拉 scripts64 到 `.tmp/bundles/scripts64`；`lua/sources.js loadLuaSources()` 将设备直解表经 `lua/luaText.js renderSharecfgTable()` 渲染回规范文本（bake 层零改动），缓存 `.tmp/luabuilds/{manifest.json,blobs.bin}`（md5 失配才重解）；单表缺失落 null 由调用方按表降级。覆盖表：ship_l2d / mainuiShift / character_voice / spine_expression(+\_ex) / skin_words_extra / name_code（luabuilds）+ ship_skin_template / ship_skin_words（sharecfgdata）。已知遗留：spine 拖拽配置源 SpinePaintingConst.lua 内嵌 `ship_drag_datas` 随代码体编译，当前 12-op VM 不还原（见 spine-interaction.md）。对账基线：ship_l2d 设备 4242 vs 参考明文 4033（全覆盖）、烘焙产物逐字段零差异。
- sharecfg.js 解码器面向 luabuilds 大记录的扩展：多根赋值收集（`decodeRecords(bin, start)`，sharecfgdata 每记录恰 1 根、luabuilds 文件级记录多根）、寄存器按记录头 framesize 分配、TSETV 字符串键、未知操作码 / 含 child proto 的记录整体跳过（size 自对账可越过，闭包不进产物）。

## 烘焙注入与剔除（extract.js 行为约定）

- physics3.json 必须注入 Normalization 段：游戏运行时读 `_rig` 私有格式，缺 Normalization 则物理输出全部趴平（l2d/physics.js `injectPhysicsNormalization()`）。
- 根对象 MouthOpening 的曲线是口参数覆写，已迁移到参数组末位，不再作为独立动作曲线导出（l2d/motion3.js `CRC_MOUTH` 相关分支）。
- 首末值均为 0 的开关曲线会被剔除——节点学不到回零边，因此 runtime 侧 interaction/runtime.js `applyEnd()` 有对应补账；修改剔除逻辑（l2d/motion3.js `constantKeys()` / l2d/motionState.js `boundarySwitchLike()`）必须与该补账联动。
- 未解析的哈希路径 = 跨版本死绑定，对查看器无影响，可离线撞库定案（core/bundle.js `resolveHashBindings()`，inventory.json）。

## l2d.json 烘焙（extract/l2d/l2dBake.js `bakeL2dFromSources()`）

- `live2d_offset` 与机器条目解耦：`ship_l2d_id` 为空的老皮肤照常落 l2d.json（entries 为空数组）——游戏端对无 offset 皮肤按 Live2DPainting 默认语义取景（根缩放 52 + 原点位移），缺 offset 查看器只能退回 ROI 拟合。
- ship_l2d 键 = skinId 直接连缀序号，序号宽度不定（老皮肤 1 位如 4990521、新皮肤 2 位补零如 81801101）——按模板 `ship_l2d_id` 的精确 id 直查，不做宽度启发式（l2d/l2dBake.js `parseShipL2d()`）。
- 模板有、快照缺的机器条目：warn 后按已有条目降级烘焙，缺键过滤不落 null 条目。
- `mainui_shift` 烘焙自 sharecfg/ship_skin_newmainui_shift.lua（主页 mellow 主题 per-skin 容器位移表，皮肤未收录落 null）；`painting` 一并烘焙，供取景侧半身像名单匹配（l2d/l2dBake.js `readMainuiShift()`）。

## profile.json 烘焙（extract/l2d/profileBake.js `bakeProfileVariant()`）

- 状态触发面板的游戏档案页滤网产物，数据源 = 三张表（character_voice / sharecfgdata/ship_skin_words 全量 / sharecfg/ship_skin_words_extra），设备直解优先、快照缺表时单独跳过（不影响 l2d.json）。滤网语义见 profile.md（2026-12-18 反汇编定案版）。
- 按形态三件套：`bakeProfileFromSources()` = L2D 滤网 → `<id>.profile.json`（l2d 链）；`bakePlainProfileFromSources()` = 非 L2D 全量白名单 → `<id>.profile.plain.json`（api.js 静态立绘两分支随烘，静态形态点击 no-op）；spine 皮肤 `<id>.profile.json` 由 spine/expression.js `bakeSpineProfile()` 烘（动作名落词条类别 kind）。
- ship_skin_words 的 sharecfg 侧是 `__stream__` 偏移存根，全量条目只在 sharecfgdata 侧，读错侧拿不到数据——`SHARECFG_TABLES` 必须含 ship_skin_words（曾漏，profile.json 静默缺台词源）。
- 台词数据缺皮肤条目回退同舰组默认皮肤（`skin_type === -1` 最低 id，lua/lua.js `findDefaultSkinId()`）。

## 纯静态立绘（painting 类别）

- 表情映射与场景框随烘（imageBake.js）：`meta.expressions` = ship_skin_expression.kinds
  （词条类别 → 脸名，静态形态词条点击换脸的数据源，复用 spine 链 bakeSpineExpression）；
  `meta.frames` = prefab frameContain 的 14 个场景框（画布 top-down 像素框，PaintingScaler
  帧机制裁切窗，运行时主路径不消费、留作场景复刻）。产物 `<id>.image.bg.png` = 档案页
  背景**独立落盘**（`meta.bgFile`，运行时恒 cover 垫底、不吃注入）——不再合成进画布
  （游戏内该背景是 staticBg 独立全屏层，画布外露出的正是它）。机制与运行时语义见
  static-image.md。

- 资源结构：`files/AssetBundles/painting/`（`<名>` 裸名 = 摆放 prefab，`<名>_tex`/`<名>_rw_tex` 等 = 散件贴图包），独立索引 `files/hashes-painting.csv`（`hashes.csv` 不含该前缀），`syncIndex()` 特判 AssetBundles 根。皮肤静态分类序 live2d → spinepainting → painting 去重（动态皮肤的静态退化不单独立目）。`char/` 前缀 9.8 后是 spine 已非静态图。
- **9.8 散件拼装规格**（重点）：立绘按「散件装箱 + mesh 归位」存储——人物/背景切成多边形碎块散装（省显存 + 供呼吸形变），Mesh 顶点流 = 归位坐标（单流交错 pos(3×f32)+uv(2×f32) stride 20B，channel0=位置/channel4=UV，u16 索引，顶点 y-up 须翻转成 top-down 行序，UV v=0 为贴图底行）；MeshImage prefab 的 RectTransform 链给各层矩形与 face 槽位。层词汇：`_tex` 主图、`_rw` 人物（带 mesh）、`_bj<N>` 背景、`_front/_middle/_shadow`；`touming_tex` = 4×4 占位透明图。散件闭包解析 = 设备依赖表 `files/AssetBundles/dependencies`（CompatibilityAssetBundleManifest，m_Keys/m_Values；syncIndex 特判 AssetBundles 根）。CAB 名可从 bundle 头 1024 字节正则 `CAB-[0-9a-f]{32}` 提取用于依赖对位。
- **渲染纪律**（duwei_2/2b_2/suweiaitongmeng_3 三代 + wuerlixi 9.8 新代实证）：合成几何必须走 UGUI 父链真解——根 MeshImage 挂外部场景，其 anchoredPosition/localScale 是档案页摆位（如 -403/0.72），**不属于画面内容，烘焙不取**；层矩形沿 m_Father 链逐级展开（矩形尺寸 = 锚框尺寸 + sizeDelta ×自身 scale，pivot 落在锚点参考点 + anchoredPosition，分离锚点参考点取锚框中点），画布 = 根矩形（pivot 框架）∪ 各层内容包围盒。mesh 顶点在 **mRawSpriteSize 空间**（MeshImage 序列化字段，懒初始化 = mesh bounds+1），按 `x' = (vx + delta_offset) × rect/raw` 映射到节点矩形 min 角（`MeshImage.OnPopulateMesh` 反汇编定案，delta_offset 现数据全 0）；**旧记载「顶点直出、不做拉伸」系误诊**——旧代皮肤 raw==rect 系数 1 与直出等价故未暴露，9.8 新代（wuerlixi 起）raw≠rect（各层等比 1.7~2.3），缺映射即全层散架。禁止按 meshAABB 拉伸：mesh 内容可只占 raw 空间一角（suweiaitongmeng_3 背景 mesh 2047×832 ⊂ raw 2048×1246），映射基准是 raw 空间而非内容 AABB。绘制序 = 根子树 m_Children DFS 先序（=UGUI 绘制序，后者在上，suweiaitongmeng_3 layers 子序 [rw,bj] 即 bj 压 rw）。采样双线性（最近邻把贴图抗锯齿软边采成毛边）。对齐判据：表情贴图 vs rw 层栅格化结果在 face 槽位区域逐像素比（吻合≈7 色差；错位假设 17.9 直接排除）；根底图与覆盖层是不同渲染变体，**不可作对齐基准**。prefab 结构审计探针见 docs/test.md 的 image_prefab.mjs。
- **产物与命名**：`<id>.image.json`（type/name/file/width/height + faceSlot/faces）+ `<id>.image.png`（含 `bg/star_level_bg_<模板bg>` 背景 cover 铺底与 alpha 裁切）+ `<id>.thumb.png`（侧栏缩略图：dock 卡同款取景——缩放档取作者根摆位 scale（`meta.frame.scale`），中心锚脸槽位 (0.5, 0.35)（实机校准）；无摆位退脸槽 1.8 倍窗，无脸槽退场景框（biandui/info/pifu/duihua/kanban 取先见），全缺退整幅；窗口伸出画布落透明 padding 后修顶；预乘盒滤波缩到 320×428 盒内）+ `faces/<n>.png`。直出形态（`isImageBundle` 路径）缩略图 = 主贴图整幅缩 240×320。输出名带 `.image` 段：Windows 大小写不敏感，`<id>.png` 会与 spine 贴图 `<纹理名>.png` 互踩（2b_2 实证）；立绘 prefab 本地缓存名 `<名>_painting`（与动态主包 `<名>` 隔离）。extract.js 主包按条目类型分流（img→_painting、动态→<名>；无条件优先 _painting 会把 L2D 皮肤的静态 prefab 当主包——suweiaitongmeng_3 实证），动态皮肤静态侧随主形态副烘一次产出。
- **双形态两套静态退化**（suweiaitongmeng_3/4 实证，2026-12-18）：游戏对每套动态形态各烘一份退化立绘——alt 侧（如 `_4`）的 `painting/<名>` prefab + 散件 + `paintingface/<名>` 都在设备索引。alt 侧没有 catalog 条目（挂在基底条目 altPaintings 下）：pull_bundles `addStaticJobs` 对 alt 侧按设备索引数据驱动拉取（painting/<名> 在册即拉，散件/表情按依赖闭包）；extract.js 副烘的散件清单在 catalog 缺条目时回退依赖表闭包（`readDependenciesManifest`，painting/<id> 的 painting/ 依赖）。前端静态侧由形态状态选边（App.vue `formSide`，见 changeskin.md 动态立绘开关节）。
- **表情差分**：`paintingface/<名>`（走 hashes.csv）→ 本地 `<名>_face`；每皮肤 1..N 张小脸图按 prefab `face` 节点对位（节点挂画面根 MeshImage 下，矩形随父链真解到根本地系再映射画布 top-down 上缘 = 根矩形上缘 - 矩形上缘，父子级是否贴图层不作要求）；2241 皮肤覆盖。挂载端点击脸槽循环切换（默认脸起步，默认→1..N→默认）；词条点击换脸走 `meta.expressions`（见上节），机制见 static-image.md。
- 类型判定：`isImagePrefab`（MeshImage 脚本在位、无 Cubism/SkeletonGraphic）散件拼装 / `isImageBundle`（Texture2D+Sprite 直出）旧式单层。皮肤静态图分类只收录模板在册的 painting（索引混有大量非皮肤资源）。

## 皮肤目录（gen_catalog.js / update.js）

- 一键更新：`npm run update`（scripts/update.js）串 `pull_bundles.js --index` → `gen_catalog.js`，末尾 diff 报版本变化与新增/移除皮肤；任一步失败即中止。
- 大版本更新后的标准流程：`npm run clear`（scripts/clear.js，清 bundle 缓存 + 缩略图缓存 + APK dock 卡清单 + 设备索引 + models/ 烘焙产物；列清单确认后删除，只动管线自管路径，models/ 保留 .gitkeep）→ `npm run update` → 设备在线逐皮肤重拉重烘。动机：重导出后本地旧缓存按旧版本对账失效，混版本对会毒化烘焙（traps.md Ani 节）。
- UI 拉取缓存直烘：`/api/extract` 对 bundle 全部就绪的皮肤跳过 pull_bundles 直接烘焙（`bundlesReady()`：主包在盘且大小与设备索引一致；ani 的 `_res` 与索引对账，索引无条目而本地残留判不就绪）；`/api/device?painting=` 返回 `needPull`，PullDialog 据此放行「无需设备直接烘焙」。
- 判据：`painting ∈ hashes`，**大小写不敏感**（模板 painting 可含大写如 Z46_2；lua/lua.js `readTemplateByPainting()`）。静态立绘判据 = painting 类别 `<名>_tex` 在册且模板在册（见上节）；动态皮肤带静态退化落 `static: true + staticParts`（可选形态，默认仍动态）。dock 判据 = 模板 `ship_group` 在 ship_data_statistics 在册（`dockGroupsFromSharecfg`；换装 UI 锚定 dock 船只展示，NPC 立绘/CG 用图/老版本遗留模板与查无模板散件的 group 不在 statistics，整层剔除；statistics bundle 缺席空集时判据旁路保持收录）。同 painting 被 NPC twin 与真身共享时 byPainting 取在册条目（文件序首条可能是 NPC 模板，真身才携带舰名）。
- **900000+ 模板段语义**：新阵营实装舰（晶环联盟 nationality 12）、META/飓风/联动的皮肤都编在该段（老皮肤在该段有镜像条目，同 painting 由 byPainting 文件序去重）——**不可按 id 整层剔除**（会错杀 542 条真皮肤），改按名过滤 `isPlaceholderName()`（全问号/十六进制码名/乱块名三种占位形态）。阵营 nationality 12 = 晶环联盟（CAMP_ORDER 与游戏筛选序一致）。
- 阵营取 `ship_group`：扫 statistics 的 nationality 字段；模板 id 尾数不可靠（qiye_9 教训）。值域：1-9 / 11 郁金 / 96 风暴 / 97 META / 其余归其他（src/catalog.js `CAMP_LABELS`）。角色字段 `character` = statistics 的 name 按 group 归并（`charactersFromSharecfg`，基础条目 id%10===1 优先于首见改造条目），前端搜索与卡片标注用，查不到不落字段。舰种字段 `type` = statistics 的 type 按 group 归并（`typesFromSharecfg`，同上基础条目优先），前端经 src/catalog.js `TYPE_LABELS` 映射卡片缀名——字样同游戏 dock 卡舰种徽章（实机对照莫斯科「重巡」↔ type 3；索引筛选分档比徽章粗，战巡/航战等无独立档）；码经逐类抽查锚定，22-24（风帆）未收录字样不缀。同名异舰（战巡/航母两个天城，group 30405/30715）按各自 group 命中属正常。
- `{namecode:N}` 占位由 name_code.lua 代换：解析与替换收敛在 `lua/nameCode.js`（`readNameCodes`/`resolveNamecode`，catalog_core.js 再导出），两条链同源消费——gen_catalog.js 目录显示名（构建语义在 `catalog_core.js`，App 内目录重排共用）、烘焙链元数据落盘名（`extract/api.js displayNameFromTemplate` 管 spine.json/image.json 两分支，`l2d/l2dBake.js` 管 l2d.json；数据源 `lua.nameCode` 由 `sources.js renderDeviceTexts` 常备渲染）。缺脚本包时占位符保留原样——占位符名 `{` 归符号类，`dev/models.js scanModels` 排序会窜到清单首位（wuerlixi 曾因此成了默认上屏皮肤，实机已重烘修复）。
- `_hx` 和谐变体整层剔除，查看器一律非和谐；目录是设备侧生成的本地产物（.gitignore，不入库），App 内重排同判据。
- 索引/目录错位陷阱：UI 拉取（api.js `/api/extract` → pull_bundles）无条件顺带刷新设备索引但不刷目录——catalog 落后于 .tmp 索引不是 gen_catalog 的 bug，重跑 update.js 平账。目录同时是 UI 执行白名单（api.js `/api/extract` 校验 painting ∈ catalog），新皮肤必须先进目录才可在 UI 拉取。
- 「新增」语义 = 设备侧新出现的 L2D/Ani bundle：游戏内未触发下载的皮肤不进目录，属正常。ani 动态皮肤走 `spinepainting/` 类别、不在 live2d 索引内——拉取与索引经 hashes.csv 全类别总索引（pull_bundles.js `readSpineIndex()`，`syncIndex()` 已前移到拉取之前），提取/烘焙/目录接入见 spine.md（例：新奥尔良 103122 深夜的亲密触诊、jianwu_2/3）。纯静态立绘走 `painting/` 类别（hashes-painting.csv + 依赖表闭包，见上节），img 条目拉取 = 散件闭包整组（prefab `<名>_painting` + 散件 + paintingface + bg）。
- scripts/dev/api.js 有接口白名单与单任务槽约束，新增接口先过白名单。
- **目录条目 `shop_id` / `default_skin`（2026-12-31）**：侧栏「最新」排序数据源。`shop_id` = 商城首次上架计数器（`templatesFromSharecfg` 烘焙时 Number 归一，非商城皮肤无字段），双形态同名合并取两侧 max；`default_skin` = `skin_type === -1` 初始立绘。**排序语义定案：这是商城上架序、不是发布时间序**——游戏侧不维护皮肤上架/发布时间，活动/婚纱皮无上架记录、复刻不影响首上架号，是数据边界内的妥协（前端比较器 `compareByNewest`，同名称预处理序稳定继承；UI 悬浮提示同步写明）。
- GBK 约束只适用于 bundle 内文本（表解码产物均 UTF-8），搜索模板前先确认编码。

## 侧栏 dock 卡缩略图（api.js `handleThumb`，GET /api/thumb?painting=）

- 未烘焙条目的缩略图回退链（已烘焙条目用烘焙产物 `<id>.thumb.png`，不经过此接口）：目录白名单 → `.tmp/thumbs/<名>.png` 磁盘缓存 → 按需拉取 → worker 线程解码 → PNG 落盘回传（`Cache-Control: public, max-age=3600`）。404 一律降级（前端记会话内失败表回占位块，刷新重试），不是错误态。
- **拉取两档**：热更目录档 = hashes.csv `shipyardicon/` 段（设备按需下载过的子集）走 adb pull 大小对账；APK 基础集档 = 设备装机自带 `assets/AssetBundles/shipyardicon/<名>.ys`，`adb exec-out unzip -p` 单条流式抽取（无 PTY 二进制安全）。清单 `unzip -l` 按 pm path 的 APK 路径缓存 `.tmp/apk-icon-index.json`（重装/换设备即失效重建，构建 in-flight 去重——并发首拉会让 adb shell 大输出互踩出残缺清单，曾实证 2670 行只剩 1835）。候选序（`shipyardCandidates`）：基底 painting → altPaintings → 去 `_asmr`。
- **覆盖率**：APK 内置 dock 卡约 2600 条（装机自带），目录候选序命中 97.8%；未命中的是新上架皮（游戏内看过即进热更档自动补上）。
- **解码走 worker 线程**（scripts/dev/thumbDecodeWorker.js，懒创建单实例、崩溃退回主线程）：bundle 解析 + ASTC 解码 + PNG 编码是同步 CPU 块，在主线程跑会把挂载期舞台资产请求切碎（「初始化舞台」被拖慢）。execArgv 须过滤 `--input-type` 类求值旗标（worker 继承主进程 execArgv，冒烟进程带旗标会炸 worker）。
- **设备选择**：`pickLocalSerial()` 模拟器端口（`127.0.0.1:*`/`emulator-*`）优先、TLS/mDNS 远程殿后——connect.js `pickRepresentative` 按「无冒号优先」恰会把 TLS 条目排前，不能拿设备组代表端口直接用。缩略图链的设备表走 10s memo（`queryDevicesCached`；逐请求身份 token 收集是秒级 adb 往返浪费），弹层与拉取链仍走实时 `queryDevices()`。
- 并发闸 `withThumbSlot`：全局 2 路 + 同名去重（并发请求共享同一 Promise）；磁盘缓存命中不进闸（4-5ms 直出）。热更新窗口：`npm run clear` 会清 `.tmp/thumbs` 与 `.tmp/apk-icon-index.json`。

## 硬边界

- 落盘代码与正式文档不出现任何工具溯源话术（如「移植自 / ported from」），只写行为与格式约定本身。
- 探针与临时验证脚本不进仓库：必须以 resolveSkin 参数化、不写死默认皮肤表，验证完成后删除（见 testing.md）。
