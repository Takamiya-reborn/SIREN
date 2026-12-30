<div align="center">

# SIREN

_SIREN Is Redressing the Entire Navy_

<img src="public/logo.png" width="96" height="96" alt="SIREN" />&nbsp;<img src="public/divider.svg" width="4" height="96" alt="" />&nbsp;<img src="public/vue.svg" width="96" height="96" alt="Vue 3" />

![Vue 3](https://img.shields.io/badge/Vue_3-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)
![PixiJS](https://img.shields.io/badge/PixiJS-E72264?style=flat-square)
![Node](https://img.shields.io/badge/Node-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![adb](https://img.shields.io/badge/adb-3DDC84?style=flat-square&logo=android&logoColor=white)

</div>

_SIREN_ 全称 _SIREN Is Redressing the Entire Navy_ 。碧蓝航线（Azur Lane）皮肤查看工具，只需游戏下载所有资源文件即可。

还在因为电脑上需要安装模拟器来游玩的烦恼吗？感觉玩皮肤的时候关卡等功能都很多余？皮肤买了却没有舰船上身？

使用本项目即可解决这些问题，只需要连接你的手机(使用数据线或者远程调试都可以)，开启adb调试之后，就可以Enjoy这个外置的Dressing系统！

想在手机上直接跑、连电脑都省掉？`mobile` 分支还提供了独立的 Android 应用版（见 [使用](#使用) 的「Android 应用」一节）。

## 目录

- [资源要求](#资源要求)
- [版权说明](#版权说明)
- [技术栈](#技术栈)
- [查看器实现](#查看器实现)
- [项目结构](#项目结构)
- [使用](#使用)
- [测试](#测试)
- [贡献](#贡献)
- [致谢](#致谢)

## 资源要求

![游戏内「资源管理」界面](public/requirement.png)

请保持资源最新状态：游戏内「资源管理」处各资源更新完成后再拉取。

## 版权说明

- 本项目为非官方的粉丝工具，与《碧蓝航线》的开发商及发行方（蛮啾网络、勇仕网络、Yostar 等）无任何关联，未获得其授权或背书。
- 本仓库仅包含代码与文档，**不包含任何游戏资源**。相关资源需使用者自行从本人合法获取的游戏客户端中提取，提取产物仅供本地学习交流，**不得再分发**。
- 自游戏客户端提取的资源归原权利方所有，不受本仓库 MIT 许可证约束；MIT 仅覆盖本项目自身的代码与文档。
- `tools/` 内的第三方工具随仓库分发：`tools/adb/` 来自 Android platform-tools（Apache 2.0，`NOTICE.txt` 随目录保留）；`tools/Il2CppDumper/` 来自 [Perfare/Il2CppDumper](https://github.com/Perfare/Il2CppDumper)（MIT），各自归其原作者所有，遵循其自身许可证。
- 提取游戏资源可能违反游戏用户协议，由此产生的风险由使用者自行承担。
- 如权利方认为本项目侵犯其合法权益，请通过 Issue 联系，核实后会及时移除相关内容。

## 技术栈

| 层         | 技术                               | 用途                                                                   |
| ---------- | ---------------------------------- | ---------------------------------------------------------------------- |
| 前端框架   | Vue 3 + Vite                       | 图鉴页面与皮肤清单                                                     |
| 渲染       | PixiJS + pixi-live2d-display       | L2D 舞台渲染（Cubism 4/5 模型）                                        |
| 提取工具链 | Node + unityfs-js                  | 解包 UnityFS、读 moc3/贴图/动画曲线（ASTC 贴图 texture2ddecoder-wasm） |
| 动画转换   | Unity AnimationClip → motion3.json | 关键帧曲线换算 Cubism 贝塞尔段                                         |
| 视频转码   | ffmpeg-static                      | 解锁动画 CPK 解密后转 H.264 MP4（npm 依赖，二进制不进仓库）            |
| 逆向参考   | Il2CppDumper                       | dump 游戏 C# 程序集（逆向期语义参考，使用流程不需要）                  |
| 资源采集   | adb                                | 从模拟器/设备拉取游戏资源                                              |

## 查看器实现

游戏资源的目录、文件职责与开发技术见 [azurlane.md](docs/azurlane.md)；提取、解析以及如何将结果还原为可运行模型见 [unpack.md](docs/unpack.md)。查看器本身只保留以下几条实现纲领：

- 前端使用 Vue 3 + Vite，PixiJS 与 pixi-live2d-display 负责模型加载和渲染；bundled 的 Cubism Core 为 5.x，向后兼容加载 4/5 两代 moc3。
- dev server 实时扫描 `models/<角色>/<皮肤id>/`，前端按模型入口加载皮肤，无需手工登记。
- 标准 Cubism 资源负责渲染，`char.json`、`interaction.json`、`l2d.json` 和 `profile.json` 作为本项目扩展数据，分别承载基础交互参数、动作状态信息、参数机配置和档案页词条按钮清单。
- `fades.json` 保存 Unity Animator 按动作提取的 AnyState 转场时长；查看器按 clip 应用交叉渐变，并让交互参数复位使用同一时长，缺失时回退到 300ms。
- 状态触发面板对齐游戏舰船档案页：按钮清单按游戏词条表（`character_voice`）与台词数据筛选烘焙为 `profile.json`，主界面词条按台词数截断、差分 Ex 按钮齐全；未烘焙时回退为动作组清单。
- 设置面板提供四档渲染画质（标准/高清/超清/极致，滑条松手提交、原地秒切）：渲染分辨率倍率与超采样、Cubism 遮罩缓冲、各向异性过滤与 mipmap 随档联动，均受 GPU 上限自动收敛；默认高清。
- 动作库补丁对齐游戏本体运行时语义：曲线目标分组序归一、参数落笔去钳位（游戏直写原值，越出 moc3 量程的值是合法姿态）。
- 舞台恒定锁 60fps 对齐游戏节拍（闸值取 63 绕开 pixi v6 节流的整数毫秒截断）；`pixi-live2d-display` 与动作库补丁走挂载链异步 chunk，主包（目录页首载）不含 L2D 库。
- 帧耗时剖析随调试面板内置（模型求值/内核重建/渲染/参数机/提示层/HUD 六段每帧毫秒读数），每帧读数组装仅在调试面板在场时进行，交互点提示层带量化签名跳重画——普通游玩态每帧只剩模型求值与渲染。
- `idle` 动作支持先切换变体再播放，适用于用背景网格切换待机摆位的皮肤；被新动作顶掉的旧反应不会遗留“播放中”状态。
- 渲染画质三档（工具栏「画质」切换：流畅 / 高清 / 超清，默认流畅，localStorage 持久化）：流畅档低占用（移动端 ASTC 压缩直通）；高清档移动端将 ASTC 经 GPU 硬解为预乘 RGBA8 并生成完整 mipmap 与各向异性过滤；超清档在高清之上轻度超采样（受 GPU 帧缓冲上限封顶）。Cubism 遮罩离屏缓冲随档位升至 512/1024/2048（库默认 256 的眼部/发丝遮罩易呈锯齿）。
- `src/stage/` 负责皮肤类型无关的舞台共享层（挂载分流、揭幕、手势、取景、画质档位），`src/l2d/`、`src/spine/` 与 `src/image/` 是三条平行的皮肤链（L2D / ani / 纯静态立绘），拖拽参数机与交互状态机（`src/l2d/dragmachine/`、`src/l2d/interaction/`）属 L2D 语义；详细还原规则以 [unpack.md](docs/unpack.md) 为准。
- ani（spine）皮肤走独立挂载链（spine 4.3 → 官方 4.1 JSON，pixi-spine all-4.1），贴图按直通 alpha 渲染（4.x 导出实测，atlas 文本的 `pma:` 假声明剥离）；拖拽交互对齐游戏 SpinePainting 状态机（`ship_drag_datas` 烘焙为 `dragData`，hit_area 白名单 + 触区可见性门控后按 Unity 射线口径分发）；提取与烘焙见 [unpack.md](docs/unpack.md) 3.4 节。
- 双形态皮肤（L2D 与 ani 并存，或 ani↔ani 两段动态皮肤）提供游戏同款「动态立绘开关 + 形态段位」：开关控制动态/静态（关 = 当前形态侧的静态退化立绘，两套退化各随其动态形态烘焙），段位在两条动态形态间切换（切换动画由独立的 changeskin 转场覆盖层播放，事件驱动换挂与换入时机），拉取链对配对条目整组拉取；实现细节与已知限制见 [unpack.md](docs/unpack.md) 3.5 节。
- 纯静态立绘（painting 类别，9.8 散件拼装格式）走独立挂载链：散件 mesh 重组 + 档案页背景独立垫底（恒 cover，不吃取景注入）+ 表情差分（脸槽点击循环，状态面板词条按 `ship_skin_expression` 表换脸），取景 = 根摆位缩放 + 居中（有意不同于游戏内的偏移定位：查看器状态面板悬浮不占位），作为动态皮肤的可选形态（默认仍动态）；详见 [unpack.md](docs/unpack.md) 3.6 节。
- 未烘焙 `l2d.json` 的皮肤仍可加载，但会跳过参数机层，退回基础交互路径。
- 未烘焙 `profile.json` 的皮肤状态触发面板回退为动作组清单，不影响加载与交互。
- 档案页「获取」词条的解锁演出自动烘焙：profile.json 带 `unlock` 词条的皮肤自动拉取 `originsource/cpk/unlock_<id>.cpk`，按 libcri 解密算法还原为 MPEG-2 裸流并经 ffmpeg-static 转码为 `<painting>.video.mp4`，词条点击全屏播放（游戏 ShipProfileScene.PlayCpkMovie 同语义）；设备离线或缺包时词条照常出、点击 no-op。算法与容器口径见 [unpack.md](docs/unpack.md) 3.7 节。

## 项目结构

```
scripts/              # 提取脚本：update.js（目录一键更新）、pull_bundles.js（资源拉取 + 数据表/scripts64 拉取）、clear.js（缓存清理）、extract.js + extract/（解包重组并烘焙交互配置、词条清单与 fades.json）、gen_catalog.js（皮肤目录生成）；adb/（adb Connect 连接层：命令执行、设备发现、多端口同设备去重）；lua/（设备直解 Lua 域：scripts64/luachunk/sharecfg 解码链、luaText 规范文本渲染、lua.js 规范表解析器、sources.js 数据源 I/O、lzma.js 自研 LZMA 解码）；pull_cs.js / disasm.js 为逆向期 C# 语义核对（使用流程不需要）
tools/adb/            # Android 平台工具（Apache 2.0，NOTICE 随目录分发）
tools/Il2CppDumper/   # 游戏 C# 程序集 dump 工具（MIT，逆向期参考，仅保留 x64 主程序与 config.json）
models/               # 导出的标准 Cubism 模型（moc3 v4/v5），按 <角色>/<皮肤id> 两级目录组织（不入库）；changeskin/ 顶级目录例外，存放双形态换装转场覆盖层（跨皮肤共享，不入侧栏）
src/                  # Vue 前端（图鉴 + 舞台 + 交互层）
├── catalog.js        # 皮肤清单与目录（MODELS/CATALOG，唯一带 Vue 依赖的模块）
├── components/       # UI：stage/（Stage 双类型通用舞台壳 + ctx 装配 + 生命周期）、hud/（HUD 面板：壳 + 工具排 + 折叠组壳 + 6 面板组 + 共享样式）、sidebar/（SkinTab/StateTab 侧栏 + 筛选状态）
├── stage/            # 皮肤类型无关的舞台共享层（普通模块 + ctx 对象，不依赖 vue）：mount（挂载总入口，按 url 分流两条皮肤链）、reveal（揭幕时序）、gestures（指针手势）、camera（取景）、clickEffect（触点涟漪）
├── l2d/              # L2D 皮肤链：mount/（挂载链 + 诊断）、motion/（动作库补丁、播放 API、曲线差分）、hud/（每帧读数、参数注入）、fx/（氛围层、调色板、誓约戒指）、dragmachine/（拖拽参数机）、interaction/（交互状态机）
├── spine/            # spine 皮肤链：mount/（挂载链 + 取景几何 + 停格诊断）、interaction（触区交互状态机）、expressions（表情覆盖层）、changeskin（双形态换装转场覆盖层）
├── image/            # 静态立绘皮肤链：mount/（Sprite 挂载 + contain 取景 + 表情差分点击循环）
└── platform/         # 资源寻址（皮肤目录、changeskin 覆盖层 URL）
```

`.tmp/` 为管线工作目录（gitignore），由脚本按需自动创建：`pull_bundles.js` 建 `.tmp/bundles/`（含 scripts64 与 sharecfgdata 数据表）与 `.tmp/luabuilds/` 解包缓存。

## 使用

### 图形界面（推荐）

```bash
npm install
npm run dev
```

打开页面后左侧皮肤列表以游戏 dock 卡同款竖版立绘缩略图展示（无缩略图条目退占位块），标注皮肤名与所属舰名（舰名后缀舰种，同游戏 dock 卡徽章字样）；搜索框支持皮肤名、舰名与皮肤代号，可按阵营（白鹰/皇家/重樱等，对齐游戏内筛选）与资源状态（已烘焙/已缓存/未拉取）过滤：资源在盘的条目为绿色圆点，点击直接加载；未拉取条目点击后弹层确认（展示当前 adb 连接的设备，同一设备的多路 adb 端口自动去重，多台不同设备时以下拉菜单选择目标），确认后 dev server 自动完成"设备拉取 bundle → 解包烘焙 → 加载"全流程，完成后条目转绿并自动上屏。需要模拟器/手机以 adb 连接。

皮肤目录（显示名清单 + 拉取白名单）不在仓库内，由设备侧数据生成：首次使用（目录缺失）侧栏出现「生成皮肤目录」引导，点击即自动完成"索引刷新 → 目录生成"，全程无需手工登记；也可用命令行 `npm run update`（见下文「皮肤目录维护」）。目录生成前侧栏回退为只显示已烘焙的皮肤。

### 命令行

想用命令行把脚本按顺序跑一遍也可以，文件处理全程自动，无需手工登记：

```bash
# 1. 安装依赖
npm install

# 2. 从设备拉取皮肤 bundle（模拟器开着即可，未指定 --serial/--host 时自动扫描常见模拟器端口；同一设备的多路 adb 端口自动去重）
#    如果不知道皮肤id是什么就使用 --list <关键词>
#    资源关键词就直接是拼音拼的
#    比如: node scripts/pull_bundles.js --list wuzang
node scripts/pull_bundles.js <skin_id>

# 3. 解包重组为标准 Cubism 模型（v4/v5），并自动烘焙 ship_l2d 交互配置（烘焙数据源由第 2 步 --index 随索引拉回的 scripts64 与 sharecfgdata 数据表设备直解）
node scripts/extract.js <skin_id>

# 4. 启动查看
npm run dev       # dev server 实时扫描 models/ 生成皮肤清单，新增皮肤刷新页面即生效
```

以上流程不涉及 `tools/Il2CppDumper/`：它是逆向期理解游戏 C# 语义的参考工具（见 [azurlane.md](docs/azurlane.md)“逆向参考文件”），跑通查看器用不到，`tools/adb/` 则由第 2 步的 `pull_bundles.js` 调用。

### 皮肤目录维护

`public/catalog.json`（显示名 → bundle 名映射，纯名字元数据；条目另带阵营、所属舰名与舰种）由 `scripts/gen_catalog.js` 从皮肤模板/阵营数据与设备侧 live2d 索引生成，是设备侧产出的本地产物（gitignore，不入库）。数据源全部设备直解——`pull_bundles.js --index` 把游戏数据文件（`sharecfgdata/` 分类）与脚本侧主包 scripts64 拉到本地后由自研解码器直接读出，新皮肤当期就能拿到真名。目录只收录非和谐版本：`_hx` 后缀的 CN 审核和谐变体 bundle 不拉取不收录；也不收录换装 UI 永不展示的条目（NPC 立绘/CG 用图/老版本遗留模板的舰船不在 dock 数据在册）。图形界面也可以直接发起生成：侧栏「生成皮肤目录」按钮走同一条链路。

游戏版本更新后一条命令完成重生成，末尾自动对比新旧目录、列出新增/移除的皮肤名：

```bash
npm run update    # 串 pull_bundles --index → gen_catalog
```

注意目录收录的是设备侧已下载的 L2D bundle：游戏内未预览过的皮肤、以及 ani 类动态皮肤（会动但无交互）不会出现，属正常。

单独重排目录也可以按步骤跑：

```bash
node scripts/pull_bundles.js --index   # 刷新 .tmp/ 索引并拉回 sharecfgdata 数据表与 scripts64
node scripts/gen_catalog.js            # 重新生成 public/catalog.json
```

### 游戏大版本更新后

设备侧资源全量重导出/换格式后，本地缓存的 bundle 与烘焙产物按旧版本对账失效（混版本对会让烘焙炸在解析期），一条命令清空重来：

```bash
npm run clear       # 列清单确认后删除：bundle 缓存 + 设备索引 + models/ 烘焙产物
# 之后设备在线逐皮肤重拉重烘（UI 点选或 pull_bundles.js <skin_id>）
```

清理只动管线自管路径，`.tmp/` 下的手工排查文件不碰；`models/` 删除时保留 `.gitkeep`。皮肤目录是本地产物不被清理动到；想收录新版本的皮肤名（新舰船、新皮肤），在侧栏点「生成皮肤目录」即可重新生成。

### Android 应用（mobile 分支）

`mobile` 分支在主分支之上叠加 Capacitor Android 壳，把查看器打包为独立 Android 应用：整条"拉取 → 解包烘焙 → 上屏"链路在手机本地闭环，无需电脑、模拟器或 adb 数据线。游戏更新后皮肤目录自动重排适配（启动时对账设备资源版本，重排期间蒙版阻断提示），只有软件级功能改动才需要发新 APK。应用支持自更新：启动与设置面板「应用更新」均会检查 GitHub Releases，有新版本时在应用内下载并静默安装（Shizuku 可用走静默安装，否则回退系统安装器）。详见该分支的 README。

## 测试

测试位于 `scripts/tests/`，覆盖模型扫描、交互状态机、拖拽参数机和氛围层等逻辑。在仓库根目录执行：

```bash
# 运行全部测试
npm test

# 或直接调用测试入口
node scripts/tests/run_all.mjs

# 只运行文件名包含指定字符串的测试，例如交互相关测试
node scripts/tests/run_all.mjs interaction
```

测试入口会自动发现并串行运行全部 `test_*.mjs` 文件，最后按退出码汇总结果。

`scripts/tests/probe/` 另有不进测试入口的诊断 CLI——交互管线场景重放与分区审计（drive.mjs）、复位/姿态差分（diff.mjs）、moc3 资产与配置阅读（moc3.mjs / config.mjs）等，排查“点击不触发/播错动作/扭曲错位”类运行时问题时手动运行，用法见 [docs/test.md](docs/test.md)。

## 贡献

欢迎以 Issue 反馈问题、以 Pull Request 提交改进。环境准备、测试要求、提交规范与版权红线见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 致谢

- [Perfare/Il2CppDumper](https://github.com/Perfare/Il2CppDumper)（MIT）—
  dump 游戏 Il2Cpp 程序集，交互逻辑还原（`Live2dChar` 等 C# 侧语义）由此入手
