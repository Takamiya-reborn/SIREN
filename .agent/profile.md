# 档案页词条按钮（状态触发面板）

查看器右侧「状态触发」面板对齐游戏舰船档案页（图鉴收藏 → 档案 → 资料页）。游戏侧代码在 scripts64 的 view 脚本（`ShipProfileScene` → `ShipProfileInformationPage`，全量字节码经 `scripts/tests/probe/lua_disasm.mjs` 反汇编解读，方法语义均 handler 级实证）。按钮清单从全局词条表出发、按 per-skin 台词数据筛选——**不是从模型动作组出发**。

## 游戏侧链路（2026-12-18 反汇编定案）

数据三张表（设备直解）：`character_voice`（luabuilds，按钮权威定义：`voice_name`/`key`/`profile_index`/`l2d_action`/`spine_action`/`sp_trans_l2d`/`unlock_condition`）、`sharecfgdata/ship_skin_words`（台词全文；sharecfg 侧同名文件是 `__stream__` 偏移存根）、`ship_skin_words_extra`（luabuilds，差分档位词）。

**双路径清单**（`InformationPage.GetCvList(isLive2d)`，isLive2d = 当前查看形态是否 L2D）：

- **L2D 形态** → `AssistantInfo.GetCVListForProfile(skin.spine_use_live2d == 1, skin.id)`：遍历 `character_voice.all`，滤网五道——①`isDisableSpecialClick` 命中跳过（touch2 AB 屏蔽；L2D 路径传词条表、白名单路径传 key）②`unlock_condition` 首元素 < 0 跳过（-1 永不显示，Lua 1-based 首元素 = JS 数组 `[0]`）③`l2d_action == ""` 跳过 ④`l2d_action == "get"` 走 `PaintingShowScene.GetSkinShowAble`（= `get_showing.show == 0` 未播解锁动画；现数据无此词，痕迹代码）⑤**`sp_trans_l2d == 0` 与 nil 恒收录；`== 1` 仅 param 真（spine_use_live2d == 1，混合形态）收录；其他值跳过**。即纯 L2D 皮肤（spine_use_live2d=0）的 L2D 形态藏 sp==1 的 detail/feeling/battle 族（这些词在 spine 侧播放），混合形态则两族全收。
- **非 L2D 形态（spine/静态）** → `ShipWordHelper.GetCVList()` = **全词条白名单**：只滤 ①②，不查 l2d_action 空与 sp_trans——获取/登录/素材收集等在此路径出现，无词条目的按钮由显隐层裁掉（见下）。

**按钮显隐**（`ShipProfileCvBtn.Update`）：`ucHidden = unlock_condition 首元素 < 0`；`noWord = textContent ∈ {nil, "", "nil"}`。非 L2D：藏 = `ucHidden 或 noWord`；L2D：藏 = `ucHidden 或（noWord 且 l2d_action:match("^main_")）`——**main_N 无词才藏、有词照常显示，非 main 除 uc 外恒显**。??? 锁定文案 = `shipGroup:VoiceReplayCodition` 另一闸（蓝图/META/好感度/誓约），不影响按钮存在性。

**词表回退语义**：`textContent` 取自 `GetWordAndCV(skinId, key[, slot])`，本皮肤词表缺词时回退默认皮肤词表（`setmetatable __index` 代理）——本皮肤没写 陌生/友好/誓约 等词时按钮仍显示（吃默认皮肤的词）；main 按 `|` 分段取第 N 段，缺段 = 无词。`words_extra` 反之**不回退**：`ExistExCv` / `GetMainSceneWordCnt` 直查本皮肤 skinId，本皮肤 words_extra 为空 = 全页无 Ex 按钮、无 mainEx 按钮。

**`character_voice.all`**：白名单数组在设备侧任何数据源（luabuilds 脚本侧、sharecfgdata、character_voice_special）都**不存在**，85 条词条全量解码且无跳过记录——推断为运行时加载层生成（键序即词条赋值序）。按全表遍历 + 上述滤网/显隐已完全复现实测（2026-12-24 wuzang_3 双形态对齐），留待带联动词的皮肤（ryza/atelier/asmr 族有词时）验证。

**Ex 按钮**：`UpdateCvList` 对每个词条无条件 `AddCvBtn + AddExCvBtn` 成对创建；Ex 可见 = 非 uc 藏 且 `ExistExCv(skinId, key, mainIndex, maxFavor)` 有差分词（words_extra 按**好感档位**匹配，matchFavor ≤ 当前好感），Ex 文案 = 返回的差分词、cvPath 拼 `_ex`。feeling1~5 文案经 `shipGroup:getIntimacyName(key)` setmetatable 覆写 voice_name；mainEx 文案 = `i18n("word_cv_key_main") .. 槽位 .. "Ex"`，槽位区间 = `GetMainSceneWordCnt(skin,-1)+1 .. GetMainSceneWordCnt(skin,maxIntimacy)`（好感档位驱动的追加段）。差分角标三函数（ShipWordHelper，CvBtn/ExCvBtn/MainExCvBtn 反汇编定案 2026-12-25）：普通按钮 = `ExistDifferentWord(id, key)` 本皮肤写了该词（**main 按 slot 拆段逐槽判定**）；Ex 按钮 = `ExistDifferentExWord(id, key, mainIndex, favor)` **本皮肤差分词 vs 默认皮肤差分词**双 GetWordAndCV 对比（words_extra 不回退 → 默认侧缺词即有角标）；mainEx 按钮 = `ExistDifferentMainExWord(id, key, mainIndex, GetMaxIntimacy())` 满好感档对比 main_extra 追加段。

旧记载勘误：~~"sp_trans_l2d===1 在混合形态隐藏"~~（实际混合形态恒收 sp==1）；~~"sp==0 仅纯 L2D 收录 / sp==1 恒收"~~（两分支都反了，真实语义见上表）；~~"L2D 形态 main_N 全藏"~~（实为无词才藏）；~~"GetCvList 三重嵌套是反编译噪声"~~——真实逻辑即上表双路径。反汇编操作数注意：比较指令的常量第二操作数走 B 索引查 `kn`/`kgc`（数值走 kn、字符串走 kgc），`记录` 的 `kn = [1, 0]` 曾导致 `isnen B=0` 被误读成比较 0（实际比较 kn[0]=1）；`isfc` 是 branch-and-store 变体（条件真则跳转保持原值，否则落 false 继续），非恒真分支。

## 查看器实现（按形态独立，产物三件套）

- `bakeProfileVariant(sources, skinRef, {plain})`（extract/l2d/profileBake.js）：`bakeProfileFromSources` = L2D 滤网（①②③⑤，touch2/get 按用户定案放开）→ `<id>.profile.json`；`bakePlainProfileFromSources` = 白名单（仅①②）→ `<id>.profile.plain.json`（静态形态用，点击 no-op）。extract.js 的 L2D 链烘前者，api.js 静态立绘两分支（拼装/直出）烘后者。烘焙期直接应用按钮显隐规则：无词 main_N 两形态都裁、非 main 仅 plain 裁；词存在性 = 本皮肤词表优先 + 默认皮肤词表回退；words_extra 只查本皮肤（Ex 按钮、mainEx 追加段、diff 差分标记同口径）。差分角标按上节三函数语义烘焙（main 槽位拆段、Ex/mainEx 对比默认皮肤差分词）。2026-12-24 wuzang_3 实测对齐（L2D 15 条 / 静态 29 条与游戏档案页逐条一致）。
- spine 链 `bakeSpineProfile`（spine/expression.js）→ spine 皮肤自己的 `<id>.profile.json`，2026-12-25 起对齐 plain 白名单口径：无词裁剪（非 main 无词藏）、差分 Ex 按钮落词条类别 kind（`<kind>_ex` 回落 `<kind>`）、mainEx = words_extra.main_extra 追加段（`ex: true`）、差分角标同 L2D 口径、extra 只查本皮肤——旧行为回退默认皮肤 extra 出 mainEx 是错的（suweiaitongmeng_4/fage_3 的 mainEx 据此移除，游戏本就无）。运行时（spineMount.js）`hasKind` 动作过滤已删：面板 = 烘焙清单原样（游戏按钮清单 = 词存在性，骨架缺动作点击 no-op）；Ex 词条回落基础词条播（骨架无 `_ex` 动作，与 L2D 链 checkActionExist 同语义）。
- 前端：l2dMount 读 profile.json、imageMount 读 profile.plain.json、spineMount 读 profile.json（经 `metaSibling` —— 注意其正则须同时剥 `model3.json`/`spine.json` 入口，spine 链曾因只剥 model3 静默回退内置占位清单）。`Stage.play` 对纯静态立绘 no-op。
- 双形态皮肤的静态侧随形态状态选边（App.vue `formSide` + `dynamicOn`，见 changeskin.md）：动态立绘关时展示当前形态侧的静态退化——基底侧 `<id>.image.json` / alt 侧 `<altId>.image.json`（游戏对每套动态形态各有一份静态退化）。静态形态词条点击 = 表情换脸（`meta.expressions`，见 static-image.md）。

## 已知近似 / 待实测

- `isDisableSpecialClick` 的 AB/屏蔽细节未反汇编（查看器一律放开，与用户定案一致）。
- feeling 文案的 `getIntimacyName` 替换未实现（i18n 表不在快照），一律 voice_name。
- Ex 好感档位匹配按满档近似——2026-12-25 数据核销：全 words_extra 表 500 条目**零多档位**（单档阈值 100/1100），并集 = 精确，无需逐档实现。
- `character_voice.all` 白名单疑为运行时生成（数据源不存在，见游戏侧链路一节），带联动词的皮肤（ryza/atelier/asmr 族写了词的）待实测验证全表遍历假设。
- `InformationPage.isLive2d` 的赋值点未在场景/中介 grep 到（只读），推断 = 当前查看形态是否 L2D，待实机对照。

## 获取词条解锁动画（PlayCpkMovie）

获取词条点击播**真·prerender 解锁动画**：`ShipProfileScene.lua` 的 `PlayCpkMovie/DisposeCpkMovie`（CRIWARE，`libcri_ware_unity.so` + hybridclr patch 的 `crimw.criware.runtime.dll`），资源 = `originsource/cpk/unlock_<皮肤id>.cpk`（全表 72 个 unlock + `_hx` 变体，UR/高级皮肤在册；不在 hashes.csv、用 adb 直拉，类别不在 pull_bundles 支持内）。容器 = CRI CPK（魔数 `CPK `）：CRID 头块（@UTF 目录，schema 含 CRIUSF_DIR_STREAM/fmtver/filename/filesize/datasize/stmid/chno/minchk/minbuf/avbps，源资产名如 `H39`，另有 `.mp4` 后缀引用）+ `@SFV` 数据块流（**块 = 帧**，24B 块头含 3000-tick 时码与通道 id 0x95d，序列头明文 1024×576@24，量化表默认 intra 表，源为 MPEG-1/2）。**帧体加密未解**：序列头后帧数据无 start code、穷举单字节 XOR/字节对换全负、ffmpeg `mpegvideo` demuxer 判 "sequence header damaged"、JSMpeg 解码出整屏绿块——CpkMode/Codec/DpkItoc 字段与 CRIUSF stmid 是解密线索（探针 scripts/tests/probe/cpk_extract.mjs，解密另开分支）。查看器接入（5a6e7cc）：获取点击播 `<id>.video.mp4`（ffmpeg-static 转码，解密后重出产物）——src/spine/videoOverlay.js 全屏覆盖层（probeUnlockVideo 探测缓存 + 播完/点击关闭 + 换挂 `_videoCleanup` 收）、spineMount 探测产物注册 `_videoPlay('unlock')`、Stage.vue 分派视频优先于皮肤链；缺产物 = 按钮照常出、点击 no-op。运行时已删 `hasKind` 动作过滤：面板 = 烘焙清单原样（游戏按钮 = 词存在性，见上节）。
