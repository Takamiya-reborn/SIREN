# CPK 解锁动画（USM/Sofdec1 解密与烘焙管线）

触发词：CPK、USM、Sofdec1、解锁动画、unlock 视频、 crib。

档案页「获取」词条的解锁演出源文件 = 设备 `originsource/cpk/unlock_<skin_id>.cpk`（CRI 容器，
Sofdec1 加密）。本目录约定覆盖容器格式、解密算法与提取管线。

## 容器口径（USM 块）

- 块头 `[magic4 | size4 BE | hdr 区 | payload | foot 尾]`；**size 字段不含 8 字节 prologue**，
  块总长 = size + 8，块推进必须 `p += size + 8`。
- `hdr` 计数 = `block[9]` 单字节（非 u16），计数字节自身算在 hdr 区内（hdr ≥ 2）；
  `foot` = 大端 u16 @+0xA。payload = block+8+hdr，outLen = size − hdr − foot（= payloadLen）。
- 帧间有不定长零填充，扫描失败回退魔数查找；`@UTF` 开头与 `#` 开头的 payload 是容器元数据
  （@UTF 表、`#HEADER END`/`#METADATA END`/`#CONTENTS END` 标记），不入视频流。
- outLen < 0x240 的帧不满足解密门槛（outLen−0x40 ≥ 0x200），保持原样——全是元数据或明文小帧。

## 解密算法（libcri_ware_unity.so 0x4654c，mode=1）

- key 串 = CriMgr.lua `DecrypterConfig.key`（十进制 "621561580448882"），直 parse 成 64 位；
  托管/原生两侧各 ^ 0xD47EB533AEF7E5 相互抵消，无需额外变换。
- 表展开 0x461f8：T1[32] = key 字节算术混合、T2 = ~T1。T3（0x41e9c 静态 XOR 路径用）本类影片
  不走；0x46960 取反层同样不涉及。状态结构 [ctx+0x157A0]：+0=mode、+4=T1、+0x24=T2、+0x44=T3，
  设 key 时初始化一次，运行期无回写。
- loop1：payload[0x140, outLen) 按 32B 块滚动 XOR——块 0 密钥流 = T2，块 b+1[j] = T2[j] ^ 前块
  明文[j]（CBC 式链）。
- loop2：payload[0x40, 0x140) 按 16B 块 SA/SB 链（T1 前后两半做种子，交替 ^= 链材料后回写），
  链材料 = payload[0x140, 0x240) 的 loop1 明文。
- [0, 0x40) 明文头。流 = 纯 MPEG-2 语法披 MPEG-1 壳（无 b5 扩展但 P/B 帧宏块层用 MPEG-2 语义），
  无 @SFA/@SFB 音频轨。

## 管线

- 解密纯函数 `scripts/extract/cpk.js` `decryptUnlockCpk`；编排 `scripts/extract/unlockVideo.js`
  `ensureUnlockVideo`（cpk 缺盘 → adb 设备快探 → pull_bundles `--cpk` → 解密 → ffmpeg-static
  转 H.264 MP4）。
- 映射：`unlock_<skin_id>.cpk` ↔ `<painting>.video.mp4`，id/painting 取 profile.json 的
  `skin_id`/`painting` 字段（如 wuerlixi=405030）。产物落皮肤目录，前端
  `src/spine/videoOverlay.js` 按「获取」词条点击全屏播放（ShipProfileScene.PlayCpkMovie 同语义）。
- 提取决策点在 extract.js 末尾：profile.json 带 `unlock` 词条才触发；设备离线/缺包只警告，
  词条点击降级 no-op。
- 转码定档 ffmpeg-static（npm 依赖，二进制不进仓库）；不转码直接喂 jsmpeg 不可行（其纯
  MPEG-1 解析，P 帧 macroblock_type VLC 失配必花屏、B 帧直接跳过）。

## 逆向工具（scripts/tests/probe/）

- `cpk_probe.mjs`：CPK/CRID 容器体检（@UTF 表解析 + 帧扫描）。
- `cri_lib_disasm.mjs`：libcri 容错反汇编小窗口（`disasm.js` 对 libcri 会崩，用此替代）。
- `cri_lib_probe.mjs`：dynsym/字符串定位；`cri_lib_xref.mjs`：ADRP+ADD xref 扫描。
- libcri 位于 `.tmp/apk-extract/lib/arm64-v8a/`；PT0 段 vaddr==fileoff，PT1 delta=0x10000。
