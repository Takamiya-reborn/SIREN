# unlua：摆脱 Lua 社区仓库依赖

_本项目把「游戏数据表 → 查看器」的最后一环收归自有工具链的计划与进度记录。_

## 目的

当前管线有一个外部依赖：`pull_lua.js` 从社区仓库 [AzurLaneLuaScripts](https://github.com/AzurLaneTools/AzurLaneLuaScripts) 拉取明文 Lua 快照。模型/贴图/动画的提取链已全自有，但以下数据仍受制于社区 dump 的更新节奏：

- `ship_skin_template` / `ship_data_statistics`：皮肤显示名、阵营（catalog.json 的名字来源）
- `name_code`：`{namecode:N}` 占位符代换表
- `ship_l2d` / `ship_skin_expression`：交互配置烘焙数据源
- `character_voice` / `ship_skin_words`：档案页词条链

社区快照滞后时（新皮肤当期就出现过：目录条目退化为 `derived: true` 的 painting 名），管线只能等。本计划的目标：**从设备上的游戏数据文件直接解出这些表**，让 `pull_lua.js` 降级为备胎，全链闭环。

## 已确认的设备侧事实（2026-12-16 实测）

- 设备索引 `files/hashes.csv` 含 `sharecfgdata/` 分类，30+ 个表 bundle，关键目标全部在列：
  - `sharecfgdata/ship_skin_template`（4166652 B）
  - `sharecfgdata/ship_data_statistics`（4523638 B）
  - `sharecfgdata/ship_skin_words`（5763512 B）
- `files/AssetBundles/scripts64` / `scripts32` 是**单个大文件**（约 40 MB），全高熵、无任何魔数——这就是历史上未破的脚本加密，社区仓库正是绕过了它。
- `files/AssetBundles/hybridclr/hotfix/` 有 7 个热更 C# DLL（**未加密裸 PE**，含 `azurlane.hotfix.dll`、`yongshi.blrp.runtime.dll`），已拉回排查：内容是音频 CueSheet 与渲染管线逻辑，**不含表加载代码**；表加载在主程序集（APK 内 `libil2cpp.so`）。

### ship_skin_template 黑盒分析结论

拉回的 `sharecfgdata/ship_skin_template`（4166652 B，与索引 CRC 行对账一致）：

- **不是 UnityFS 容器**（普通 live2d bundle 头部正常），文件内无 `UnityFS` 魔数。
- **不是加密数据**：字节直方图全文件均匀偏斜（`00` 4.3%、`03` 4.2%，远超随机的 0.39%），整体熵 6.73 bit/byte。
- **不是字节对齐 LZ**：LZ4 block（起始偏移 0–16）、deflate raw/zlib/gzip、brotli 全试失败；模 4 相位熵完全一致（6.72–6.73），无贯穿全文件的记录结构。头部约 200 字节有局部模式（`ff→fa` 递减标签 + 递增计数对），但主体是均匀位流——特征指向**位打包 / 静态码表**格式的自定义变换。
- 已知明文锚点全部未命中：ASCII（`nuomandi`/`painting`）、UTF-8/UTF-16LE/GBK 中文皮肤名，GBK 对密度 49.3% 仅略高于随机基线 39.5%。
- 结论：黑盒路线信息不足，转 APK 二进制路线（读 `libil2cpp.so` 里的加载例程）。_（后续定点反汇编证伪了"熵编码"指向，见下方格式定案。）_

### APK 二进制路线侦察（libil2cpp + libtolua）

- 新 APK（2026-12-10 客户端，2.07 GB）已拉回，`pull_cs.js` 提取并重新 dump（`.tmp/cs/dump/`）。
- `LuaResLoader : LuaFileUtils`（xlua/tolua 文件层）反汇编确认：`ReadFile → ReadDownLoadFile/ReadResourceFile` 全程 `File.ReadAllBytes` **裸读无解密**——解密不在 C# 文件层。
- 原生 Lua VM 为 **LuaJIT**（`libtolua.so`，arm64 652 KB，dynsym 导出 lua_*/luaJIT_*，toLua# 经 dlsym 调用）。bcread 头校验反汇编读出：魔数 `ESC 'L' 'J'` + **版本字节 2**（官方 2.1 为 1，游戏自改），flags 要求 **位3 置位**。_（初查时"bcread 全路径无解密"的结论不准确：解密不在头校验，而在 proto 解析器 0x44f34 内的四层变换，见下方格式定案。）_

### sharecfgdata 表文件格式（阶段一收官定案，2026-12-16）

**解码链全定案**（libtolua.so arm64，定点反汇编 + 全量实证）：

```
luaL_loadbufferx(0x46790) → lua_loadx(0x46508) → lj_vm_cpcall(L, NULL, &ls, cpparser)
→ cpparser(0x46420，mode 'b'/'t' 校验) → bcread(0x45740，头校验) → proto 解析(0x44f34) → lj_str_new(0x3351c)
```

C# `LuaConfDataReader`（dump.cs TypeDefIndex 1213）`ReadBufferFromCSharp` 裸切片文件后与静态 `Header_32`/`Header_64`（各 5 B）/`Footer`（26 B）拼成完整 LuaJIT dump 喂 luaState；`.cctor` 实证三数组尺寸 5/5/26。**文件本体即记录流，无独立容器头**；Header 内容 = `ESC 'L' 'J'` + 版本字节 2 + dumpflags。

**bcread 头校验**（0x45740）：魔数逐字节 `cmp #0x4c`('L')/`cmp #0x4a`('J')/`cmp #2`（版本 2，官方 2.1 为 1）；dumpflags 高 4 位须为 0、位3 必置位、位1 置位（跳过每记录的 debug uleb）。

**文件本体 = `{ [uleb size][proto record] }*` + `[0x00]` 终止**；size 不含自身 uleb，解析须恰好消费 size 字节（自带对账判据）。Footer 仅用于收尾对账。

**proto record 四层自逆变换**（0x44f34）：

1. 头 4 字节前缀异或链：`h[i] = r0^r1^…^r[i]`，解码出 flags/numparams/framesize/sizeuv 四字节（sizeuv = h3）
2. uleb sizekn / sizekgc / sizebc
3. bc 段：sizebc×4B，指令 i：`b1 = ~b1`、`b3 ^= i`
4. uv 段：sizeuv×2B
5. kn 段：sizekn 项，首字节 `(v<<1)|has64`；`v>63` 时低 6 位 + 7 位续读组（首组移位 6，其后 +7）；has64 再读 uleb 高 32 位
6. kgc 段：sizekgc 项

**kgc/value 编码**（0x449a0 与 0x451ac 同一函数族）：

- uleb tag；`tag>=5` = 字符串，len = tag−5，**payload 解码 `plain[i] = ~(cipher[i] ^ i)`**——SIMD 主循环 + 标量尾巴，掩码 = 字节序号（常量向量 0,1,2,3 @0x45730/0x44cd0），变换自逆（编码==解码）
- value tag：0 = nil、1 = false、2 = true、3 = uleb 整数（int32 口径，>0x7fffffff 补码还原）、4 = 双 uleb（低32 | 高32<<32 = double 原始位型）
- kgc tag：0 = child、1 = tab（`[uleb nhash][uleb narray][narray 个值][nhash 对 键/值]`）、2/3 = i64 双 uleb、4 = 四 uleb complex

**实证**：ship_skin_template（4,166,652 B）→ **2929/2929 记录对账通过、字节覆盖 100%**（0x3f93fc/0x3f93fc）；表文本为 **UTF-8**。数值解码：`illustrator2` = 4294967295 = int32 的 −1（已按补码还原落地）。

**旧结论修正**（黑盒阶段与阶段一误判，作废）：

- 字符串 payload 不是熵编码/静态码表——是位置异或+取反的简单变换；旧"熵编码特征"源于探针错位采样。
- "[tag=5][len] 双字"误读——实为单个 uleb(5+len)，旧探针整体错位一字节，"XOR 流 fb ee f4…" 是错位噪声。
- "buli？——" 锚点未命中是按 GBK 搜索所致，本表文本为 UTF-8（GBK 约束仅适用 live2d bundle 内文本）。
- 阶段一"value tag 0/1/2 = 即时整数 0/1/2"误判——实为 nil/false/true（KPRI 编码，`spine_action_offset=false` 实证）；"record = TDUP 主表常量"静态解码路线作废，bc 必须模拟执行。

**探针**：`.tmp/probe_unlua/probe_dec3.mjs`（全量解码+对账）、`probe_tolua_xref3.mjs`（xref/dynsym 工具）、`probe_strscan.mjs`（编码公式穷举）、`probe_formal.mjs`（正式解码器三表全量对账，可复跑）；其余阶段二排障探针（dec4/bc0/bcdiff/rec/dispatch/rela/audit）结论已沉淀进正式模块，可删。

### 阶段二：bc 语义与正式解码器（核心收官，2026-12-17）

**关键定性：记录不是静态表常量，而是运行时构造指令流**。每条目一个 proto；主表常量（kgc 里最后一个 tab，nhash 即原始字段数）只装标量字段，表值字段（tag / live2d_offset / fx_container / bound_bone / smoke 等）由 bc 在运行时 NEWTABLE + 逐字段赋值构造。kgc 里与字段名同名的"诱饵"常量是真数据与填充混排，静态挑拣不可行，必须模拟执行。

**解释器定位**（libtolua.so，LuaJIT 2.1.0-beta3 自定义 90 op）：

- handler blob 0x2ba50–0x2f750；取指 dispatch 模式 = `ldr w16,[x21],#4` → `add x9, x22, op*8` → `ldr x8,[x9,#0xf38]` → `br x8`（x22 = global_State，dispatch 表在 +0xf38，第二张 +0x1418）。
- dispatch 表运行时构建：0x39190 处循环读 `.rodata 0x8fc70` 的 **90 项 u16 偏移表**，handler = `0x2ba50 + off[op]`，同时填两张表。文件 op 字节直接索引，无静态指针表。
- 数据表记录只用到 12 个操作码（全部经 handler 反汇编实证）：

| op | 语义 |
|---|---|
| 0x4e GETTAB | `R[A] = _ENV[kgc[B]]` |
| 0x51 GETFIELD | `R[A] = R[C][kgc[B]]` |
| 0x4d KGC | `R[A] = kgc[B]`（表取可变副本，字符串取引用） |
| 0x4c TNEW | `R[A] = 新表`（asize = D&0x7ff，hsize = D>>11，D = B\|C<<8） |
| 0x56 TSETS | `R[C][kgc[B]] = R[A]` |
| 0x57 TSETB | `R[C][B] = R[A]`（整数键立即数） |
| 0x55 TSETV | `R[C][R[B]] = R[A]`（键取自寄存器；落到 _ENV 链上即根赋值） |
| 0x09 KNUM | `R[A] = kn[B]`（kn[0] = 条目 id，每记录恒 1 项） |
| 0x08 数字装载 | `R[A] = 0.0 + 符号扩展 int16 D`（编译器 materialize 数值立即数，如 −0） |
| 0x2e UNM | `R[A] = −R[D]` |
| 0x32 RET | 记录结束 |
| 0x4a KPRI | `R[A] = nil/false/true`（B: 0/1/2；预留，当前数据未出现） |

- **kgc 索引反向**：VM 按负索引访问（`mvn` 后 `kgc[-(B+1)]`），即 `kgc[-(B+1)] = 文件序倒数第 B+1 项`；文件序 kgc[0] 通常是首表值字段名/chunkname 似字符串，真正的路径常量（"_G"/"pg"/"base"/表名）在文件序**末尾**。
- bc 指令四字节 op/A/B/C：A = ~b1、C = b3 ^ 指令序号、B 原样；16-bit D = B|C<<8。
- tab 常量数组段首槽恒 nil 占位（Lua 1-based 的 0 号槽），有效元素 = arr[1..n−1]；narray = 0 即空表。
- 根赋值模式固定：`TSETV R0[R1] = R2`，R0 = `_G.pg.base.<表名>` 占位链，R1 = kn[0]，R2 = 条目表。

**正式解码器**：`scripts/extract/core/sharecfg.js`（`decodeSharecfg(bin) -> Map<id, 表对象>`，小 VM 模拟器，无 I/O；语义规格在其头注释）。格式要点另回写 .agent/extract.md。

**全量对账**（probe_formal.mjs，对社区快照 9.8.160 逐条目逐字段）：

| 表 | 快照条目 | 结果 |
|---|---|---|
| ship_skin_template | 2907 | 2907/2907 ✓ |
| ship_skin_words | 2640 | 2640/2640 ✓ |
| ship_data_statistics | 4174 | 4174/4174 ✓ |

差异全部可解释：设备数据比快照新 4 天（二进制多 22/18/28 条新条目 + 2 处 9xxxxx 测试船调参漂移 + 4 条 `\n` 转义等价）；快照有而二进制无的条目为 0。设备侧 sharecfgdata bundle 位于 `/sdcard/Android/data/com.bilibili.azurlane/files/AssetBundles/sharecfgdata/`（adb 直拉；pull_bundles 不覆盖该目录）。

**数据源边界**：sharecfgdata 分类只含数据表（skin template / words / statistics 等 32 张）。`name_code`、`character_voice` 在社区仓的 sharecfg/ 侧 = 脚本侧编译产物，对应设备 scripts64，不在本格式覆盖范围，仍走社区快照（见阶段三）。

### 阶段三：管线接入（收官，2026-12-17）

**gen_catalog.js 数据源开关**（设备直解优先，社区快照回落）：

- `pull_bundles.js --index` 随索引把 `sharecfgdata/ship_skin_template` + `ship_data_statistics` 拉回 `.tmp/bundles/sharecfgdata/`（镜像设备目录布局；大小与 hashes.csv `sharecfgdata/` 行对账一致即跳过；拉取失败只警告不中止）。
- `gen_catalog.js`：设备 bundle 在盘即 `decodeSharecfg` 直解（`templatesFromSharecfg`/`campsFromSharecfg` 两个纯转换函数，收已解码 Map）；缺失或解码失败时警告并回落 `.tmp/lua/CN/` 社区快照。`buildCatalog` 改收轻量模板列表，与数据源解耦；decodeSharecfg 的 Map 插入序 = 文件序，「同 painting 取首条」「camp 取首见」语义两条路径一致。
- 实测差分：设备直解产物严格优于快照——快照滞后滞留的 `derived: true` 条目全部转正（空想/诺曼底/失控边缘等新皮肤真名+阵营，derived 10→1，剩余 1 条为无模板的 CG 合集皮肤正常回退）；双形态 kongxiang_2/kongxiang_3 按同名合并语义正确并入 altPaintings。
- `pull_lua.js` 职责不变：控制层语义参照（live2dmgr 等）与 `name_code` 代换表仍走社区源；catalog 链路对它的依赖降为回落备胎。

### 社区管线侦察

- 社区 JSON 数据仓 [AzurLaneData](https://github.com/AzurLaneTools/AzurLaneData) 由 GitHub Actions 驱动，跑私有 Docker 镜像 `ghcr.io/azurlanetools/azex/azex`（Python 模块 `azex`）；azex 源码未公开、镜像匿名拉取被拒（DENIED）。该仓 CN 数据 2026-12-11 同样落后——社区两条数据线（Lua/JSON）共用滞后源。
- [AzurLaneTools](https://github.com/AzurLaneTools) 组织另有 `ljd`（LuaJIT 反编译器）等仓库，佐证游戏脚本为 LuaJIT 字节码系。

## 验证机（已知明文配对）

手头同时握有两样东西，构成标准破译环境：

1. **明文**：社区快照 9.8.160（2026-12-15）。绝大部分表跨版本不变，可用其配对当前密文。
2. **完整性对账**：设备 `hashes.csv` 每个文件带 CRC32。解出候选明文后 CRC 对得上即为硬验证——不需要任何二进制逆向就能裁决对错。

## 计划（由便宜到贵，每步有明确的继续/中止判据）

### 阶段一：容器格式破译（已收官，2026-12-16）

对 `sharecfgdata/*` 表文件识别容器/压缩格式：

1. 已知明文锚点扫描：GBK/UTF-8 中文（皮肤名）、数值字段模式，判明是否压缩、何种对齐
2. 结构分析：头部字段语义（长度/计数/版本）、块边界、重复周期
3. 横向对比：拉多个 sharecfgdata bundle 看头部是否同构（同构 = 一次破译全类通用）
4. 压缩算法假设逐一验证：LZ4 变体 / zstd（无魔数帧）/ Snappy / 自研 LZSS，每发用 CRC 裁决

### 阶段二：表格式解析（核心收官，2026-12-17）

容器破开后，识别表内记录布局（字段名/键值结构），实现二进制 → 表数据读取。bc 构造语义 + 正式解码器 + 三表全量对账已完成（见上节）；解析逻辑迁移见阶段三。

### 阶段四（待实现）：scripts64 破译，脚本侧彻底脱离

阶段三只接管了 sharecfgdata 分类（32 张数据表）；要完全脱离 AzurLaneLuaScripts，剩余依赖全部编译在设备 `files/AssetBundles/scripts64`（scripts32 为 32 位对应物）里——单个 40 MB 高熵文件、无任何魔数，外层加密未破（社区仓库同样是绕过而非破译）。本阶段由后续实现，路线与已知事实如下。

**剩余依赖盘点**（pull_lua.js 当前清单，按断供影响分级）：

| 表 | 烘焙用途 | 断供影响 |
|---|---|---|
| sharecfg/ship_l2d | L2D 交互配置烘焙 | 新皮肤无交互参数（已烘焙皮肤不受影响） |
| sharecfg/ship_skin_expression(+_ex) | spine 表情差分烘焙 | 新 ani 皮肤表情缺失 |
| sharecfg/character_voice | 档案页词条链 | 新皮肤状态触发面板回退动作组清单 |
| sharecfg/ship_skin_words_extra | 词条补充 | 同上 |
| sharecfg/name_code | {namecode:N} 代换 | 共用模板舰名（弗莱彻级等）显示退化 |
| sharecfg/ship_skin_newmainui_shift | 主页容器位移 | 新皮肤落 null（有回退） |
| sharecfgdata/ship_skin_words | 档案页词条全量 | 解码器已就绪，读取层顺带切设备直解 |
| view/mgr 下 live2d*/spinepainting*/changeskinlink 等 | 控制层语义参照 | **非阻断**：已一次性消化进代码与 .agent/ 文档，不随版本漂移；未来游戏改交互语义时再从解密 dump 取 |

**已知事实**（阶段一~三实证，可直接引用）：

- scripts64 在设备 hashes.csv 有行（`scripts64,40910710,<md5>`），解密正确性可用 md5/大小对账，配合已知明文配对（社区快照 9.8.160 提供绝大多数表预期内容）构成标准破译环境。
- bcread 头校验（libtolua.so 0x45740）要求 `ESC 'L' 'J'` + 版本字节 2；sharecfgdata 破开后头部即此魔数。scripts64 无魔数 ⇒ 存在**外层加密/包装层**，位置未定位（LuaResLoader C# 文件层裸读无解密；hybridclr 7 个热更 DLL 已排查不含表加载代码）。
- 内层 proto 记录格式与四层自逆变换已完整实现（`scripts/extract/core/sharecfg.js`）：记录头前缀异或、字符串 `~(c[i]^i)`、bc 指令 `b1=~b1, b3^=i`、kn/kgc/value 编码、kgc 反向索引。
- kgc tag 0 = child proto（sharecfgdata 数据表未用到，解析层已留位）。

**路线**（由便宜到贵，每步有裁决判据）：

1. **定位加载链**：dump.cs 全量 grep `scripts64`/`scripts32`/文件名常量，找 C# 侧读取入口；沿调用链定点反汇编解密例程（Il2CppDumper 产物在 `.tmp/cs/dump/`）。禁全量 capstone 扫描，只开小窗口。
2. **外层剥离**：按反汇编实现解密，以「输出头部出现 `ESC 'L' 'J'` + 版本 2」与「内层记录 size 自对账」裁决；md5 只对密文负责，不作明文判据。
3. **数据构造子集复用假设先行**：sharecfg/ 表同为 `pg.base.<表名>[id] = {...}` 构造语义，其 proto 有可能与 sharecfgdata 同构（12-op 构造流）——先拿 ship_l2d 等表试解，命中即零新增 VM；不命中再补 proto 树（child proto 递归）与完整指令集（跳转/调用/闭包），规模大一圈。
4. **表提取器**：从解密 dump 按根赋值目标表名筛出脚本侧 sharecfg 表，产出与社区快照同构的明文或 Map；对账社区快照（容差 = 版本漂移）。
5. **管线接入**：l2dBake / expressionBake / profileBake / gen_catalog（name_code）读取层切设备直解（含 ship_skin_words 顺带切换），`pull_lua.js` 退役为备胎，最终删除。

**纪律**：探针一律落 `.tmp/`；假设穷举+自校验（见 unlua-reverse-script-alignment 纪律）；结论回写本文档对应小节并更新进度清单。

## 进度

- [x] 设备侧目标定位（sharecfgdata 分类、scripts64 形态）
- [x] APK 拉回 + 新版 il2cpp dump；LuaResLoader/libtolua 反汇编（VM=libtolua 内嵌 LuaJIT，toLua# dlsym 调用）
- [x] **阶段一收官（2026-12-16）**：容器与四层变换全定案——bcread 头校验、记录头前缀异或、字符串 `~(c[i]^i)`、BC 指令变换、kn/kgc/value 编码；ship_skin_template 2929 记录全量对账
- [x] **阶段二核心收官（2026-12-17）**：bc = 运行时构造指令流（非静态表常量），12 个操作码经 handler 反汇编实证、kgc 反向索引定案；正式解码器 `scripts/extract/core/sharecfg.js` 落地，三张表全量对账社区快照通过（2907/2640/4174，零反向缺失）。剩余：gen_catalog 解析逻辑迁移二进制源
- [x] **阶段三收官（2026-12-17）**：`pull_bundles.js --index` 拉回两张数据表到 `.tmp/bundles/sharecfgdata/`；`gen_catalog.js` 设备直解优先、社区快照回落（`buildCatalog` 改收模板列表）；实测设备产物全面优于快照（derived 10→1，滞后新皮肤全部转正）。`pull_lua.js` 对 catalog 链降级为回落备胎，控制层语义参照职责不变
- [ ] **阶段四（待实现）**：scripts64 外层加密破译 + 脚本侧 sharecfg 表提取（ship_l2d / expression / character_voice / name_code 等 7 表）+ 烘焙链读取层全面切设备直解，`pull_lua.js` 退役——路线、依赖盘点与判据见上文阶段四定案段；完成即完全脱离 Lua 社区仓库
