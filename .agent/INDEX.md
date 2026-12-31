# AI 协作索引

本目录是全工具共享的项目级文档。各条目按「什么任务读什么」组织，只维护项目级持久事实，不放会话性内容。

| 任务 | 读 |
|---|---|
| 新功能 / 改行为，不确定落在哪个文件；实现纲领 / 仓库布局 | [architecture.md](architecture.md) |
| 提取、烘焙、皮肤目录、缩略图、资源格式 | [extract.md](extract.md) |
| 状态触发面板（档案页词条链、滤网、Ex/差分、profile.json） | [profile.md](profile.md) |
| ani/spine 皮肤（语法、烘焙、挂载、目录） | [spine.md](spine.md) |
| spine 皮肤交互状态机（拖拽配置、门控、双形态联动、表情层） | [spine-interaction.md](spine-interaction.md) |
| 双形态换装转场（changeskin，探查纪要未定案） | [changeskin.md](changeskin.md) |
| 动作播放、挂载、交互、物理、视线、渲染画质档位等运行时行为 | [runtime.md](runtime.md) |
| 静态立绘运行时（取景、背景 cover、表情换脸、注入语义） | [static-image.md](static-image.md) |
| 皮肤小游戏（type 13 从动轮 / 15/16 下棋 / 棋盘清盘 / C# 参数覆盖语义） | [minigames.md](minigames.md) |
| mobile 分支（Android 壳、提取后端、Shizuku 桥、目录自动重排、离线模式/缓存管理、静态形态链、应用自更新等移动端任务） | [mobile.md](mobile.md) |
| CPK 解锁动画（USM/Sofdec1 解密、unlock 视频烘焙管线） | [cpk-usm.md](cpk-usm.md) |
| 已知根因对照（现象 → 机制） | [traps.md](traps.md) |
| 测试命令、布局与编写要求 | [testing.md](testing.md) |
| 代码风格、资产边界、提交消息（CM）、分支工作流（main/mobile 铁律）等项目约定 | [conventions.md](conventions.md) |

锚点约定：各文档以「文件 + 函数符号」定位实现（不用行号，行号随提交漂移），grep 函数名即达；改代码时同步更新锚点。

维护纪律：

1. **写回须经用户把关**：完成开发或测试后不立即写回，先向用户汇报——做了什么改动、测试结论或根因是什么、是否正确——由用户确认后再回写本目录；擅自回写会让未经把关的结论堆积、越滚越难纠。
2. 只记与代码绑定、可 grep 验证的事实；过期条目立即删除，不留「可能还有用」的。
3. 改了对应代码就顺手更新锚点；发现文档与代码矛盾，先改文档。
4. 一个文件一个主题；新主题开新文件并在本表加一行，摘要写触发词，不写内容概括。
