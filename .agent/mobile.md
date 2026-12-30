# 移动端制作

## reference

分支铁律（merge 单向下行、共享文件归属回 main、lockfile 冲突解法等）见 [conventions.md](conventions.md)「分支工作流」节；本分支职责：吸收 main 更新保证功能同步，只叠移动端壳代码。

## 构建链路
- `npm run apk`（scripts/mobile/build_apk.mjs）= vite build → cap sync → gradle → 产物提升 android/SIREN.apk；`--skip-web` 只跑 gradle。环境要点（JDK 21 自动探测 / sdk.dir 正斜杠 / GRADLE_USER_HOME=.tmp/gradle-home）见脚本头注。**跑法坑**：前台管道接 `| tail` 之类的缓输出读法会全程无输出、久挂像卡死（gradle 非 TTY 时输出缓冲，tail 又攒到最后才吐）——脚本跑法一律后台执行 + 日志落文件（如 `> .tmp/apk-build.log 2>&1`），完事读日志尾部。
- `npm run release <版本号>`（scripts/mobile/release.mjs）= 写回版本号 → 复用 build_apk.mjs 全量 debug 构建 → 产物改名归档 release/SIREN-v<版本>.apk（仓库根 gitignore 目录，与 android/SIREN.apk 开发产物分开）。版本号唯一来源是 android/app/build.gradle（versionCode = major*10000 + minor*100 + patch 推导，versionName 直写），package.json version 只跟随；产出 debug 签名包可直接分发。**发版收尾须把 release/SIREN-v<版本>.apk 原名上传到 GitHub Release 对应 tag**——应用自更新按资产名 `SIREN-vX.Y.Z.apk` 找包（命名即协议，改名/漏传则检查不到更新）。
- `npm run release <版本号>`（scripts/mobile/release.mjs）= 写回版本号 → 复用 build_apk.mjs 全量 debug 构建 → 产物改名归档 release/SIREN-v<版本>.apk（仓库根 gitignore 目录，与 android/SIREN.apk 开发产物分开）。版本号唯一来源是 android/app/build.gradle（versionCode = major*10000 + minor*100 + patch 推导，versionName 直写），package.json version 只跟随；产出 debug 签名包可直接分发。
- lua 随包基线 public/lua/（gitignore）由构建期供给（本地 .tmp/lua/CN 快照优先，curl 社区仓库兜底）；lua.js 三层取数（随包 → IndexedDB → 社区双源），清单含表情差分两张表（ship_skin_expression / _ex，spine 表情层烘焙源）。社区仓库已按 `<服务器>/` 前缀分目录（CN/…），无前缀旧路径 404——lua.js 与 build_apk 兜底均已改 CN/ 前缀。
- 启动图标由 scripts/mobile/gen_launcher_icons.mjs 从 public/logo.png 生成全部密度 mipmap（自适应前景保留透明由背景层垫色，legacy/round 黑底合成）；logo 更新后重跑该脚本，垫色在 res/values/ic_launcher_background.xml。

## 应用自更新（2026-12-31，待实机复测）

- **更新源 = 本仓库 GitHub Releases**：`api.github.com/repos/Takamiya-reborn/SIREN/releases/latest`（WebView fetch，CORS `*`，10s 超时）→ 资产按 `SIREN-vX.Y.Z.apk` 名匹配（release.mjs 产物约定，命名即协议）→ 远端 versionCode > 本地才算更新（versionCode 由 release.mjs 按 major*10000+minor*100+patch 推导；相等/降级/解析失败一律不算）。纯版本逻辑独立在 src/mobile/updateVersion.js（无 vue/@capacitor 依赖，test_update_version.mjs 单测直测）。
- **链路分层**（src/mobile/updater.js 模块级 reactive 状态机）：检查（`idle/checking/available/none/error`）→ 下载走**原生层**（SirenUpdate 插件 `download`：HttpURLConnection 流式写 `getExternalFilesDir("update")/SIREN-update.apk`，每 256KB notify progress，尺寸对账失败清残包）——不走 WebView fetch，Release 资产重定向 objects.githubusercontent.com 的 CORS 不保证，且流式落盘顺带解决大文件内存与进度上报 → 安装分流。
- **安装分流**：Shizuku granted 优先走 `ShizukuFile.installUpdate` → FileBridgeService（shell uid UserService）新增 AIDL 方法 `installApk(path)` 跑 `pm install -r`（合并输出回传退出码+尾段 4000 字符，签名不符 `INSTALL_FAILED_UPDATE_INCOMPATIBLE` 原样带出提示卸载重装）；成功即 done 态——**pm install -r 会杀进程，等效重启，是预期行为**。Shizuku 不可用走 `SirenUpdate.installSystem`：`canRequestPackageInstalls()` 假 → 跳系统「安装未知应用」设置页并置 need-permission 态（授权后点重试，包已在盘只走安装段）；真 → FileProvider + ACTION_VIEW 拉起系统安装确认。
- **AIDL 变更已 bump FileBridgeService.VERSION 1→2**（同版本 UserService 不重绑陷阱）；APK 下载落应用专属外部目录是因为 shell uid 读 `/sdcard/Android/data/<本应用>/` 与读游戏目录同前提，主进程不用跨 binder 传 APK 字节。
- manifest 加 `REQUEST_INSTALL_PACKAGES`（仅系统兜底路径需要）；file_paths.xml 加 `external-files-path update/`（FileProvider 供系统安装器读包）。
- 检查时机：main.js native 分支 `startupUpdateCheck()` 启动静默检查（失败回落 idle 不打扰首屏）+ 设置面板「应用更新」行手动入口（SettingsDialog，`Capacitor.isNativePlatform()` 自查渲染，桌面零影响）；行内状态文案 + 进度条（total 未知走不定态滑动动画）+ 错误文案限高滚动（容纳 pm install 失败输出）。
- 编译坑：JSONObject 的 `getLong` 等取值方法是受检异常（throws JSONException），Capacitor PluginCall 里取 JS number 参数沿用 ShizukuFilePlugin readChunk 的 `opt("x") instanceof Number` 收窄写法。

## 目录自动重排（游戏更新适配）

- 启动对账（src/mobile/manifest.js）：`readGameIndex` 一次读全设备 hashes.csv（text + crc32 + spine 名单），以 **CRC32 + version-live2d.txt 版本串 + CATALOG_SHAPE** 三元对账 IndexedDB（siren-lua 库 files store，键 `catalogJson`/`catalogMeta`，src/mobile/catalog.js `resolveCatalog`）。CATALOG_SHAPE 是目录形态版本（buildCatalog 落新字段时递增，现值 4：shop_id/default_skin 排序字段）——游戏未更新而 APK 更新过时，旧形态 IDB 目录也强制重排一次。一致零开销零重排；不一致或无产物 → `regenCatalog`（首启/换机 = 阻塞蒙版重排，游戏更新 = 后台重排不阻塞挂载）。
- **L2D 名单源 = hashes-live2d.csv**（桌面 pull_bundles --index 同款类别索引，shizuku.js `readIndexText` 分块读）；设备 hashes.csv 总索引**不含 live2d/ 段**（0.0.1620 实测 0 行），总索引 live2d 段只作兜底。spine 名单 = 总索引 spinepainting/ 段（parseSpinePaintings 剔 _res/_asmr）。
- 静态形态目录源（initManifest 增读，缺任一按空表退化）：hashes-painting.csv 全条目 → paintingSizes（裸名 prefab + `<名>_tex` 散件混在同一目录）；hashes.csv 的 paintingface//bg/ 段 → faceSizes/bgSizes；**AssetBundles/dependencies 依赖表**（Shizuku 分块读字节 → `loadBundleFromBytes` + `readTypetree` m_Keys/m_Values，浏览器侧无 node:fs、与桌面 readDependenciesManifest 同构）→ depManifest。imagePaintings/imageParts 进 buildCatalog，条目落 static/staticParts/img/parts/bgBundle（lua.js readAllSkinTemplates 补采模板 bg 字段，App 侧 bgBundle 有源）。
- **目录字段与桌面同语义**（2026-12-21 接入）：regenCatalog 把 shipDataStatistics Lua 文本经 catalog_core.js `readCharacters`/`readTypes`/`readDockGroups`（与 `readCamps` 同款条目头切块）解析出舰名/舰种/dock 判据三表喂 buildCatalog——侧栏卡片落 character/type 标注（舰名搜索同源生效）、NPC 立绘/CG/遗留模板按 dock 判据剔除，与桌面 decodeSharecfg 直解路径（`charactersFromSharecfg` 等四函数）语义逐一对齐；statistics 表缺失按空表降级、判据旁路。
- 重排 = 居中蒙版阻断（App.vue `catalog-mask`，发起于挂载前故首帧即盖，重排期间禁止操作）：网络优先拉 Lua 三表（lua.js `loadCatalogLua`：网络 → IDB → 随包三层回退）→ `scripts/catalog_core.js` `buildCatalog`（纯函数，gen_catalog.js 同源下沉、无 node:*，compareSkinNames 也迁此，dev/models.js re-export 兼容）→ 产物进 IDB。成功展示 1.5s 放行；失败蒙版出「仍要继续」出口（防离线锁死），元数据不写、下次启动自愈重试。
- 目录不随包（与桌面端「目录设备侧生成」定案对齐，public/catalog.json 已出库）：`resolveCatalog` 简化为 IDB 产物 → 无产物即重排；新装/换机首启在启动准备窗口（initManifest 采集版本串 + CRC 对账之后）阻塞完成一次本地重排，随包 Lua 基线（public/lua/）+ 设备 bundle 名单即可离线完成，不依赖网络。
- 边界定案：重排重灌 `applyCatalog(resetReady=false)` 保 MODELS 就绪条目（重排期间拉取的皮肤不得被清，清了已挂载皮肤会从侧栏消失）；重排单飞（唯一入口 initManifest）；catalogJson/meta 分两条写，被杀缺 meta 下次自动重排。
- build_apk.mjs LUA_FILES 补 name_code.lua / ship_data_statistics.lua（离线重排的显示名/阵营兜底）。
- 实机定案（Redmi K60，游戏 0.0.1620 < 基线 0.0.1714，即「用户没更新游戏」场景）：重排 452 条 = 239 L2D + 213 纯 spine + 11 双形态、449 带阵营；二次启动对账命中零重排。
- 排障：CDP（webview_devtools_remote_<pid> 端口转发 + Runtime.evaluate）直查 IDB；删 `catalogMeta`/`catalogJson` 键可强制触发重排。

## 静态形态链（2026-12-20 适配，待实机复测）

- 提取编排（extractor.js `ensureSkin`）三分支：img 条目（设备无动态主包且 paintingSizes 有裸名 prefab）主包 = `AssetBundles/painting/<id>`、textureMode 恒 png（静态链与桌面 extract.js 同约定，不涉 ASTC 直通）；动态皮肤在 `paintingSizes.has(id)` 时主提取后**副烘**静态退化——第二次 extractSkin（prefab 作主包、散件闭包 = depManifest `painting/<id>` painting/ 前缀项剔 _hx 缺省回退 `<名>_tex`、face/bg 按索引在盘判定、bgBundle 名 catalog 优先模板 bg 字段回退），产物 sink 进同一会话目录；changeskin 不副烘。副烘失败仅 warn，动态形态产物已就绪不受影响。
- 缓存水合（cacheDir 命中路径）按产物文件名判型补全：spine.json → model3.json → image.json 三级，`meta.image` 标记静态退化产物在会话（动态皮肤与 image.json 共存时 type 仍按动态入口）、`meta.thumb` 标记缩略图在会话（与实时提取路径对齐）。
- App 接线（App.vue `pullMobile`）：markReady 对动态形态登记 staticUrl（img 条目不登记——对齐桌面 scanModels，避免 img 条目冒出多余动态开关）+ 侧栏缩略图 thumb（extractor 两条返回路径 `fileStore.sessionHasFile(<会话>, '<id>.thumb.png')` 探测后随 meta 带出，静态立绘卡片立绘位接通）；`form:'ani'` 烘完接 setSide('ani')、`form:'static'` 接 setDynamic(false)，均带 altPaintings 归属校验（提取期间切走皮肤不串写）。
- 内存注意：静态侧闭包字节（prefab+散件+face+bg）整读同驻内存，主包字节在副烘前置空解引用使峰值两段错开；闭包总和大的皮肤（rw 多层）对主进程 Java 堆 256MB 有 OOM 距离，真机峰值未实测。
- 老客户端旁路：hashes-painting.csv 缺失时 paintingSizes 为空表 → 目录无 static/img 条目、副烘判定恒假，行为与静态功能合入前一致。

## 提取缓存孤儿治理（fileStore，2026-12-29，待实机复测）

- 失效键 = bundleSize + **CACHE_SCHEMA**（fileStore.js，现值 2）：schema 是产物集版本，产物名/贴图形态/副烘增减等提取逻辑变化时 bump。旧版本 meta 无 schema 字段 → 升级 APK 后首启旧缓存全量清空、皮肤按需重提取（进度 UI 走拉取浮层）。
- 重提取前 `purge(dir)`：递归删 cacheDir `models/<dir>`，排进写盘队列串行（旧残余写先落完再删，防删后被队列旧写复活）。调用点在 extractor.js 实时提取路径（弃缓存与未命中共用），不 await——与新会话落盘写同队列天然有序、seal 收尾兜底。语义定案：**一个会话目录 = 一次提取的产物集合**（幂等），旧产物名/textureMode 切换/副烘增减不留孤儿。
- 启动清扫 `purgeStale()`：main.js native 启动点火（不阻塞首帧），models/ **两级遍历**（顶层是角色目录、meta 在 `<角色>/<皮肤>/` 层，扫浅一层会把整个角色目录判无效连好缓存一起删——首版 bug，每次启动清光缓存）逐皮肤目录读 meta，缺失/损坏/schema 不符整删（含提取中途崩溃留下的无 meta 半成品——此前无任何删除出口的一类）。promise 记忆化，`hydrate` 前先 await 收尾防清扫与水合同目录赛跑；提取写盘只可能发生在 hydrate 返回之后，竞态天然封死。
- `hydrate` 校验 `meta.schema !== CACHE_SCHEMA` 即弃缓存 → 提取路径 purge 顺带清旧目录：清扫没跑到也能单皮肤自愈。
- `revoke` 仍只回收内存（by design）：磁盘出口 = purge（重提取）/ purgeStale（启动）/ clearCache（设置页全量）/ deleteCachedSkin（缓存管理单套删）；会话内存回收走 LRU（fileStore `evictUnused`，见「离线模式与缓存管理」节）。

## 拉取链统一（PullDialog mobile 模式，2026-12-29，待实机复测）

- 入口统一 `onPullRequest` 分流（App.vue）：mobile → pullMobile（Shizuku 内存提取），桌面 → PullDialog 确认态。形态开关缺资源（`setDynamic` 关动态缺静态侧 / `setSide` 切 ani 缺动态侧）必须走 onPullRequest，**不得直置 pullTarget**——直置会让移动端弹桌面 adb 确认浮层（「未检测到 adb 设备」文案出现在本机场景）。
- pullMobile **双形态配对展开**（对齐桌面 pull_bundles 整组拉取）：CATALOG 按 painting/altPaintings 命中找条目 → `[基底, ...altPaintings]` 整组 ensureSkin，进度缀（1/n）；已就绪侧缓存水合秒级过。不整组拉的话切形态时才发现另一半没资源，得再等一轮提取。副烘失败边缘：setDynamic(false) 在 pullMobile 内被 await 时 extracting 仍 true，再触发拉取被闸静默拦下，不循环。
- PullDialog mobile 模式（props `mobile`/`mobileProgress`/`mobileError`，emit `retry`）：跳过设备确认直进进度态；进度态**锁死**（无 × 关闭钮、蒙层点击无效）防乱点；进度父层推送（`{percent, label}`，percent null 不定态滑动动画）；错误态错误原文 + 重试（重跑 lastMobileTarget）；完成先收浮层再走形态续接/自动加载。extract-chip 已删（进度浮层取代）。
- 桌面行为变化：进度态 × 关闭钮隐藏（原来可中途弃拉）——锁死语义拉齐；确认态/错误态不变。

## 离线模式与缓存管理（2026-12-30，PR #13 吸收改定，待实机复测）

- **冷启动时序**（main.js）：native 启动即挂载 App（不等清单），`initManifest()` 后台跑——`runInitManifest` 先秒读 IDB 目录（catalogJson）+ 本地缓存皮肤（fileStore `listCachedSkins`）预填充 CATALOG（条目 state 按缓存命中原地改写），再连 Shizuku 扫描索引，完成后 `applyCatalog(resetReady=false)` 重灌（保后台同步期间秒开的 MODELS 会话）。`manifestLoading` ref 供空态提示；清单未就绪点新皮走 ensureSkin 第 4 参 `waitContext`（App.vue `pullMobile`）无缝等后台索引，同步完仍无设备即抛离线错误。
- **离线模式**（manifest.js `isOfflineMode`）：findGameRoot 失败（未装游戏/Shizuku 未授权）即置位，设备上下文 null；`hydrate` 对 bundleSize null 只验 CACHE_SCHEMA 放行完整缓存；缓存删除后 `refreshOfflineStates` 实时刷新目录条目状态。已知留观项：同步窗口期 hydrate 不验 bundleSize，游戏刚更新后的短窗口可能水合旧版本缓存（对账重排不逐出已水合会话）。
- **LRU 会话回收**：fileStore `evictUnused(keep, 6)`（changeskin 会话永不淘汰）+ `touch` 升最近使用；App.vue `pruneMobileSessions` 保护 activeId + altPaintings + 刚拉取会话，淘汰经 manifest.js `unmarkReadyBySessions`（siren://\<sid\>/ 解析）摘 MODELS 条目，侧栏回退已缓存态再点即水合。
- **依赖表 IDB 缓存**：`readDependencyManifest` 只保留 painting/ 键段（`filterPaintingDeps`），按 dependencies 文件大小 + hashes.csv CRC32 双判据命中 IDB（键 `depManifestCache`）秒读，跳过数 MB UnityFS 解压；游戏更新自动重解。
- **缓存管理弹窗**（CacheDialog.vue + cacheManager.js）：占用统计（皮肤目录 + 缩略图）、单套删除（`deleteCachedSkin`，不动在播内存会话）、清空全部（clearCache + clearThumbCache，二次确认）。缓存清理走纯静默链（启动 purge/purgeStale + 提取前 purge），显式入口已撤（2026-12-31 定案：CacheDialog 仍挂 App.vue 但无入口不显示）。
- **侧栏缩略图懒加载**（thumbLoader.js，mobile 专属）：本地缓存（Cache/thumbs/\<id\>.img）→ 游戏自带 shipyardicon bundle 解码（ASTC 直解/官方导出）→ 离屏 Canvas 压 WebP 落盘；SkinTab 分批渲染（48 张增量续载）+ 视口 ±300px 按需加载，队列单飞、滑出即取消，missingOnline/missingOffline 负缓存。资源定位 `resolveShipyardIconName`：painting → alt → 剥 _asmr 后缀。
- **历史皮肤缩略图未打通**（贡献者遗留问题）：shipyardicon 只有当期新皮，旧皮 dock 小图按此前逆向证据走 **qicon/\<名\> 段**——完整包设备上枚举 `assets/AssetBundles/qicon/`（及热更目录同段）验证；APK 枚举链已就绪（ShizukuFilePlugin `listApkAssets`/`readApkAsset`：publicSourceDir + splitPublicSourceDirs → ZipFile 枚举/读条目，句柄 handleOnDestroy 关闭；AndroidManifest queries 补三服包名）。离线兜底另一路：已缓存皮肤直接从会话产物缩主贴图（桌面管线同款）。
- **皮肤排序**（useSkinFilters.js `compareByNewest`）：条目落 shop_id（lua.js `readAllSkinTemplates` 采模板 shop_id、catalog_core `buildCatalog` 合并取 max）与 default_skin（skin_type === -1）；排序 = shop_id 降序在前、default 殿后、同级保持名称序（shop_id 是首次上架计数器，约覆盖一半条目）；工具栏「最新/名称」切换，localStorage `l2d.skinSort` 默认最新。根因：游戏侧不维护上架时间字段，shop_id 是商店条目自增计数器（= 首次上架序）只覆盖进过商城的约 53%——排序是三档沉底安置而非伪精确：商城条目降序在前、无 shop_id 的非默认换装整组次之、初始立绘殿后；同级名称序不写比较器，靠 sort 稳定性继承 buildCatalog 的 compareSkinNames 预处理序。未验证：复刻重上架是否产生新 shop_id——若产生，合并取 max 的语义从「首次上架」漂成「最近复刻」，老皮会冒前（验证法见记忆「皮肤上线时序锚」）。
- **HUD 每帧减负**：`createTickerCallback` 接 isDebugVisible/isInjectVisible（hideDev + 面板开合），双关时跳过 hud.value 组装与全参数拷贝；motionJsonCache 换模型即清（修跨皮肤 clip 名撞缓存）。

## ASTC 直通（P2a）
- 注入点是 `Texture.fromURL`（astcTexture.js + blob URL 注册表），非 Loader parse 插件——pixi-live2d-display 0.4 贴图不走 Loader；v6 CompressedTextureResource 对 ASTC 不可用，自写 AstcResource。
- 容器 packAstcTexture/astcBin.js：头 20 字节对齐布局，第 8 字节为 flags（bit0 = ASTCBIN_FLAG_RAW_BOTTOM_UP，Unity 原始自底向上块序），单测 test_astcbin.mjs；能力探测不支持时回退 png，缓存可挂载性按 hasAstcTextures 校验。
- **块序定案（2026-12-28，待实机复测）**：Unity 的 ASTC **块行与块内 texel 均自底向上**；旧提取 flip=true 只倒排块行、块内 texel 未翻 → 每块内部 4/8px 阶梯锯齿。修复 = readAstcRaw `flip:false` 原样透出 + 渲染端统一翻转：流畅档去 Cubism 顶点着色器的 `v_texCoord.y = 1.0 - v_texCoord.y;`（rewriteCubismAstcShader rawBottomUp 分支），高清/超清档 GPU blit u_flipY 翻成 top-down。旧 flags=0 缓存 = legacy，extractor.js ensureSkin 自动弃缓存重提取（fileStore.astcBlockOrder 判定）。
- BaseTexture 须显式 `mipmap: MIPMAP_MODES.OFF`（astcTexture.js buildAstcTexture 直通档）：pixi v6 默认 POW2 对 2 的幂尺寸调 glGenerateMipmap，WebGL1 不允许对压缩格式生成 mip，纹理不完整报 "not renderable"（渲染成块）。
- 直 alpha → 预乘 shim（astcTexture.js patchCubismRendererStraightAlpha）：Cubism 渲染器硬编码预乘管线（片元 texture2D*u_baseColor 直出、ONE/ONE_MINUS_SRC_ALPHA、无非预乘变体），ASTC 直 alpha 数据的图集透明区 texel (白,白,白,0) 按预乘混合整块显形白块（命中分区网格本就采样透明区隐形）；修法是包渲染器实例 startUp（GL 注入点，先于着色器编译）给 gl.shaderSource 套重写，片元编译期 rgb*=a。**仅流畅档直通时注入**（platform.js 中间件按档位 + hasAstcTextures 判定）；高清/超清档 GPU blit 已输出预乘 top-down（texImage2D(null) 不吃 UNPACK 预乘，与桌面 PNG 上传预乘语义一致），不打避免二次预乘/倒置。分层注意：l2d/fx/colorPatches.js 的调色板补丁在更外层把三个片元整源换成官方 4.2 版，4.0 与 4.2 两套尾式模板都要注入（rewriteCubismAstcShader 内注释）；遮罩生成片元只用 alpha 通道不动。
- spine/changeskin clamp 到 png（atlas 页名 .png 键承载，extract api.js 注释），页名改写属 P2b。

## 渲染画质档位（src/stage/renderQuality.js，桌面/移动共用，待实机复测）
- 三档 low/high/ultra（localStorage `l2d.renderQuality`，默认 low），工具栏滑条弹层切换（Toolbar `select-quality`）。预设含：分辨率倍率与上限（ultra 桌面 1.5×/移动 1.15×超采样，移动 maxResolution 2.5/3/3.25 封顶）、Cubism 遮罩缓冲（512/1024/2048，applyClippingMaskSize 向下取 2 的幂受 MAX_TEXTURE_SIZE 封顶）、各向异性（0/8/16）、astcDecodeToRgba 与 preferMipmap。
- **遮罩/各向异性桌面移动共用一档（2026-12-30 定案）**：PR #13 曾把移动端降半（遮罩 256/512/1024、各向异性 2/4），实测收益可忽略——遮罩缓冲整帧写入（≤1MB）相对全屏 3×DPR 帧缓冲（~8MB/帧）可忽略，而眼/发遮罩锯齿回归（当初从库默认 256 提到 512 的原因）；已回退单值。移动端 maxResolution/超清超采样降档保留（真省填充率，超清 3.25 封顶）。
- 分辨率 = `computeEffectiveResolution`：dpr × 档位倍率，受 GPU `MAX_RENDERBUFFER_SIZE / 视口长边` 钳制防超采样越界；DPR 变化经 matchMedia 一次性查询监听。
- high/ultra 移动端贴图走 **GPU blit 解码**（astcTexture.js AstcRgbaDecodedResource）：离屏 FBO 一次绘制把 ASTC 硬解成预乘 RGBA8（blit 管线按 gl 上下文 WeakMap 缓存，VAO 探测隔离），之后 pixi 可生成完整 mipmap 与各向异性过滤。档位切换：跨 ASTC 直通↔解码边界走 remount（stageLifecycle.remount：CubismShader_WebGL.deleteInstance → unmount → runQualityResetHooks 清 ASTC 纹理缓存 → mount，`ctx._mountSeq` 递增使三条挂载链在途异步失效），其余档位原地 applyQuality（分辨率 + 遮罩 + 已挂贴图过滤刷新）。
- WebGL1 事实（移动端 pixi v6 默认 `PREFER_ENV=ENV.WEBGL`，settings.js——**移动端是 WebGL1 上下文**）：TextureSystem.updateTextureStyle 对 WebGL1+NPOT 静默置 `glTexture.mipmap=false`，generateMipmap 不会被调到 NPOT 上，MIPMAP_MODES.ON 无黑纹理风险；blit VAO 有 `gl.createVertexArray` 探测回落 vbo；FBO 渲染 RGBA8 合规（CLAMP + 非 mip filter 已设）。
- 遮罩缓冲升级触摸 pixi-live2d-display 私有 `renderer._clippingManager`（setClippingMaskBufferSize 重建后补 setGL），依赖库内部实现——实机验证项。桌面默认 low 档遮罩也从库默认 256 提到 512（行为变化，画质增强）。
- 切档日志 `[quality] prev→next（remount/原地刷新）`（logcat SIREN tag，Stage.vue 切档 watch）；跨直通边界 remount 期间状态文本「正在切换画质…」，挂载链起播后由「加载模型…」接管。
- 档位控件（Toolbar 画质按钮）：点开注入同款滑条弹层——卡片/行走 `.debug-panel`/`.inject-item`/`.inject-range` 既有类，range `min0/max2/step1` 吸附三档，上方 `.quality-scale` 三档标尺（标签+白刻度，CSS 只写定位壳）；确认不依赖松手事件（WebView 对 range 的 change/pointerup 不可靠）——input 驱动、停 250ms 自动确认，change 到达时立即冲正；重复 emit 无害（Stage 同值写不触发 watch）。
- 转发链坑：多级组件转发事件必须 `emit('select-quality', $event)` 带载荷——HudPanel 裸 `emit('select-quality')` 把档位丢成 undefined，`normalizeQuality` 静默回退 low（现场表现为拖动绿标签正常但档位永远不变，无任何报错）。
- 按钮亮灭只跟随面板开合（`.on: qualityOpen`，与注入按钮同语义），档位状态由按钮文字表达。

## 移动端差异（排障入口）
- 诊断：`android.loggingBehavior: none`（桥整段序列化 readChunk 返回值拖垮提取）→ console.* 经 ShizukuFilePlugin.log 进 logcat `SIREN` tag；未捕获异常同通道兜底。真机 DOM 级排障走 chrome://inspect（CDP），webview_devtools_remote_<pid> 端口转发后可 Runtime.evaluate 直查挂载链/GL 状态。
- 过桥纪律：Uint8Array 被 JSON 数组逐字节装箱（4MB ≈ 百 MB Java 堆），大字节必须 base64；写盘串行队列，seal 先等队列再写元数据。
- 主进程 Java 堆配额 256MB（与物理内存无关），OOM 看 `logcat -b crash` 的 target footprint。
- 虚拟路径：fileStore.resolve 剥 dir 前缀（会话存裸相对键）；缓存路径 meta 按产物文件名判别 type。
- 引擎中间件插入禁硬编码下标：Live2DFactory.live2DModelMiddlewares 运行时前面有 ZipLoader/FileLoader 两次 unshift（platform.js 曾因漏算插到 jsonToSettings 之前，settings 未就绪覆写不生效，moc3/贴图 XHR 直达裸 siren:// 报 Network error）；一律 indexOf(目标中间件)+1 定位。
- Shizuku 重装陷阱：app 重装/force-stop 后，同版本 UserService（:shizuku shell 进程，force-stop 杀不掉）会让 bindUserService 永不回调 → listFiles 挂死 → initManifest 挂死 → Vue 挂载被门控黑屏（无任何报错）。处置：Shizuku 应用「停止」→「通过无线调试启动」重启服务端，再重启 app；adb app_process 手动拉起的 server 会被 MIUI 秒杀（SIGKILL），不可用。
- 键盘顶起内容陷阱：Capacitor 8 SystemBars 插件（`plugin/SystemBars.java` `initWindowInsetsListener`）默认 insetsHandling=css，键盘弹出时**无视 windowSoftInputMode** 直接给 decorView 打 `paddingBottom=imeInsets.bottom`，`adjustPan` 挡不住；唯一豁免是 `adjustNothing`（`keyboardOverlaysWebView=true`，键盘视为不存在）。本壳 MainActivity 配 `adjustNothing`（键盘纯覆盖，游戏壳标准配），`SirenWebView`（app 侧同名布局覆盖 `capacitor_bridge_layout_main.xml` 换入）在 `onCreateInputConnection` 追加 `IME_FLAG_NO_FULLSCREEN|NO_EXTRACT_UI` 横屏防 IME 全屏接管。

## 遗留
- 模拟器（无 ASTC）回退 png 仍 wasm 崩溃；spine 大皮肤内存峰值未实测（P4）。
