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



## 使用

### 图形界面（推荐）

```bash
npm install
npm run dev
```

打开页面后左侧皮肤列表按「最新/名称」排序展示（最新 = 商城上架序，搜索框旁的分段器切换），标注皮肤名与所属舰名（舰名后缀舰种，同游戏 dock 卡徽章字样）。缩略图三段来源：已烘焙条目用模型实渲染产物，未烘焙条目回退游戏自带 dock 卡（dev server 按需从设备装机 APK/热更目录抽取解码并落盘缓存，与拉取链解耦、与游戏内懒加载同款并行不阻塞挂载），两者皆无退占位块。搜索框支持皮肤名、舰名与皮肤代号，可按阵营（白鹰/皇家/重樱等，对齐游戏内筛选）与资源状态（已烘焙/已缓存/未拉取）过滤：资源在盘的条目为绿色圆点，点击直接加载；未拉取条目点击后弹层确认（展示当前 adb 连接的设备，同一设备的多路 adb 端口自动去重，多台不同设备时以下拉菜单选择目标），确认后 dev server 自动完成"设备拉取 bundle → 解包烘焙 → 加载"全流程，完成后条目转绿并自动上屏。需要模拟器/手机以 adb 连接。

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
npm run clear       # 列清单确认后删除：bundle 缓存 + 缩略图缓存 + 设备索引 + models/ 烘焙产物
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

欢迎以 Issue 反馈问题、以 Pull Request 提交改进。环境准备、测试要求、提交规范与版权红线见 [CONTRIBUTING.md](CONTRIBUTING.md)。实现纲领、仓库布局与「任务 → 文件」代码地图见 [.agent/architecture.md](.agent/architecture.md)（开发者向协作文档），资源目录与格式原理见 [docs/](docs/)。

## 致谢

- [Perfare/Il2CppDumper](https://github.com/Perfare/Il2CppDumper)（MIT）—
  dump 游戏 Il2Cpp 程序集，交互逻辑还原（`Live2dChar` 等 C# 侧语义）由此入手
