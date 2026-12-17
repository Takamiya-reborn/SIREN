// scripts64 解包（平台无关）：设备侧 files/AssetBundles/scripts64（脚本侧
// sharecfg 表的载体）= Scipio.www 加密的 UnityFS bundle，内嵌 luabuilds
// TextAsset 群（assets/luabuilds/android/arm64/<分类>/<文件>.lua 的编译产物，
// LuaJIT v2 dump，luachunk.js 解码）。本模块不做文件 I/O，缓冲由调用方提供。
//
// 外层加密（libil2cpp DigitalSea.Scipio.www @0x3CED148，全量反汇编重建）：
//   文件尾 4 字节 LE = 尾部长度 key，载荷长度 = len-4-key；
//   主体按 8 字节块解密，块序 mod 4 轮换四路轮函数（全为 2 轮、sum 初值
//   0x0DFF7A0A、delta 0xF90042FB）：
//     路A: v1 -= F(v0,k[1^w],s); v0 -= F(v1,k[w],s)，w=(s>>>2)&3，F 为混合轮函数
//     路B: 标准 XTEA 半轮（k[0..3]）
//     路C: XTEA 变体，v1 键 = k[(s>>>11)&3]，v0 键 = k[c2&3]，c2=0x06FFBD05 独立步进
//     路D: v0 ^= 块字节偏移 ^ k[13]；v1 ^= 块字节偏移 ^ k[2]
//   密钥 = 游戏静态字段 uint[19]（字段 #67942，仅元素 0..3、13 参与运算）；
//   末块后的残余字节明文直通。文件另有一段 XOR 链加密的尾部校验数据
//   （Scipio.GcBuffer），与载荷无关，不参与解包。
//
// 内层容器：UnityFS v8（大端）。blocksinfo 在 16 对齐偏移、LZ4HC 压缩、
// flags 0x243（LZ4HC | hasDirInfo | hasPadding）；结构 = 16B hash + 块表 +
// 节点表（offset u64 / size u64 / flags u32 / 名字 cstring）。数据块压缩
// 类型 1=LZMA（scripts64 实测，175MB 级输出）2/3=LZ4。

import { lzmaDecompress } from "./lzma.js";

// Scipio 静态字段 uint[19] 密钥表（global-metadata fieldDefaultValues 字段 #67942）
const KEYS = [
  0x1d774bbc, 0x0096c0e8, 0x0069a28c, 0x35dacbb9, 0x0063cec2, 0x005a6ba5,
  0x1492712e, 0x0092de19, 0x000b6293, 0x03df5646, 0x005063c2, 0x007293d5,
  0x005e5ba3, 0x30c3afcb, 0x011ca676, 0x00784ead, 0x004bb902, 0x0049f48c,
  0x05813954,
];

const DELTA = 0xf90042fb >>> 0;
const SUM0 = 0x0dff7a0a >>> 0;
const C20 = 0x06ffbd05 >>> 0;
const U = (x) => x >>> 0;

// 路A 混合轮函数（disasm 0x3ced5f0..0x3ced614：两半共用的 F）
function mixRound(x, k, s) {
  const a = U((k ^ x) + (x ^ s));
  const g = U(U(U(x << 4) ^ (x >>> 3)) + U(U(x >>> 5) ^ U(x << 2)));
  return U(a ^ g);
}

function decryptBlock(v0, v1, mode, blockIdx) {
  if (mode === 0) {
    // 路A：2 轮，w=(sum>>>2)&3，v1 先动，键 1^w / w
    let s = SUM0;
    for (let r = 0; r < 2; r++) {
      const w = (s >>> 2) & 3;
      v1 = U(v1 - mixRound(v0, KEYS[1 ^ w], s));
      v0 = U(v0 - mixRound(v1, KEYS[w], s));
      s = U(s + DELTA);
    }
  } else if (mode === 1) {
    // 路B：标准 XTEA 半轮 ×2，k[0..3]
    let s = SUM0;
    for (let r = 0; r < 2; r++) {
      v1 = U(
        v1 - U(U(KEYS[2] + U(v0 << 4)) ^ U(v0 + s) ^ U(KEYS[3] + (v0 >>> 5))),
      );
      v0 = U(
        v0 - U(U(KEYS[0] + U(v1 << 4)) ^ U(v1 + s) ^ U(KEYS[1] + (v1 >>> 5))),
      );
      s = U(s + DELTA);
    }
  } else if (mode === 2) {
    // 路D：逐字节异或，键 k[13] / k[2]
    v0 = U(v0 ^ blockIdx ^ KEYS[13]);
    v1 = U(v1 ^ blockIdx ^ KEYS[2]);
  } else {
    // 路C：XTEA 变体，v1 键 = k[(s>>>11)&3]，v0 键 = k[c2&3]，c2 独立步进
    let s = SUM0,
      c2 = C20;
    for (let r = 0; r < 2; r++) {
      v1 = U(
        v1 -
          U(U(s + KEYS[(s >>> 11) & 3]) ^ U(U(U(v0 << 4) ^ (v0 >>> 5)) + v0)),
      );
      v0 = U(v0 - U(U(c2 + KEYS[c2 & 3]) ^ U(U(U(v1 << 4) ^ (v1 >>> 5)) + v1)));
      s = U(s + DELTA);
      c2 = U(c2 + DELTA);
    }
  }
  return [v0, v1];
}

// Scipio.www 解密：加密的 scripts64 → UnityFS bundle 字节
export function decryptScripts64(input) {
  const len = input.length;
  if (len < 12) throw new Error("scripts64 过短");
  const key =
    input[len - 1] |
    (input[len - 2] << 8) |
    (input[len - 3] << 16) |
    (input[len - 4] << 24);
  const outLen = len - 4 - key;
  if (outLen <= 0) throw new Error(`scripts64 尾部密钥异常 key=${key}`);
  const out = Buffer.alloc(outLen);
  let i = 0;
  let mode = 0;
  do {
    const v0 = input.readUInt32LE(i);
    const v1 = input.readUInt32LE(i + 4);
    const [d0, d1] = decryptBlock(v0, v1, mode, i);
    out.writeUInt32LE(d0, i);
    out.writeUInt32LE(d1, i + 4);
    i += 8;
    mode = (mode + 1) & 3;
  } while (i < outLen - 8);
  // 末块之后的残余明文直通
  input.copy(out, i, i, outLen);
  return out;
}

// LZ4 block 解压（标准 LZ4 block format；blocksinfo 与 LZ4 类型数据块用）
function lz4Decompress(src, expectedSize) {
  const out = Buffer.alloc(expectedSize);
  let si = 0,
    di = 0;
  while (si < src.length) {
    const token = src[si++];
    let litLen = token >> 4;
    if (litLen === 15) {
      let b;
      do {
        b = src[si++];
        litLen += b;
      } while (b === 255);
    }
    for (let j = 0; j < litLen; j++) out[di++] = src[si++];
    if (si >= src.length) break;
    const offset = src[si++] | (src[si++] << 8);
    let matchLen = (token & 0xf) + 4;
    if ((token & 0xf) === 15) {
      let b;
      do {
        b = src[si++];
        matchLen += b;
      } while (b === 255);
    }
    let mi = di - offset;
    for (let j = 0; j < matchLen; j++) out[di++] = out[mi++];
  }
  if (di !== expectedSize)
    throw new Error(`LZ4 解压长度对账失败 ${di}/${expectedSize}`);
  return out;
}

// UnityFS v8 解包：bundle 字节 → 序列化文件数据
export function unwrapUnityFS(bundle) {
  if (bundle.subarray(0, 7).toString("latin1") !== "UnityFS")
    throw new Error("解密产物缺少 UnityFS 魔数");
  let p = 12;
  while (bundle[p] !== 0) p++;
  p++; // unityVersion "5.x.x"
  while (bundle[p] !== 0) p++;
  p++; // unityRevision
  p += 8; // size u64 BE（与解密产物长度一致，作对账）
  const compBI = bundle.readUInt32BE(p);
  p += 4;
  const uncompBI = bundle.readUInt32BE(p);
  p += 4;
  const flags = bundle.readUInt32BE(p);
  p += 4;
  // v7+ blocksinfo 16 对齐（实测 flags 0x243 含 0x200 hasPadding）
  p = Math.ceil(p / 16) * 16;
  const compTypeBI = flags & 0x3f;
  if (compTypeBI !== 2 && compTypeBI !== 3)
    throw new Error(`blocksinfo 压缩类型 ${compTypeBI} 非预期`);
  const bi = lz4Decompress(bundle.subarray(p, p + compBI), uncompBI);
  let q = 16; // 跳过 uncompressedDataHash
  const blockCount = bi.readUInt32BE(q);
  q += 4;
  const blocks = [];
  for (let i = 0; i < blockCount; i++) {
    blocks.push({
      us: bi.readUInt32BE(q),
      cs: bi.readUInt32BE(q + 4),
      fl: bi.readUInt16BE(q + 8),
    });
    q += 12;
  }
  if (flags & 0x200) p = Math.ceil((p + compBI) / 16) * 16;
  const parts = [];
  for (const b of blocks) {
    const chunk = bundle.subarray(p, p + b.cs);
    p += b.cs;
    const ct = b.fl & 0x3f;
    if (ct === 0) parts.push(Buffer.from(chunk));
    else if (ct === 1) parts.push(Buffer.from(lzmaDecompress(chunk, b.us)));
    else if (ct === 2 || ct === 3) parts.push(lz4Decompress(chunk, b.us));
    else throw new Error(`数据块压缩类型 ${ct} 未支持`);
  }
  const data = Buffer.concat(parts);
  if (data.length !== blocks.reduce((s, b) => s + b.us, 0))
    throw new Error("数据块重组长度对账失败");
  return data;
}

// 从序列化文件提取 luabuilds TextAsset 群 → Map<文件名, LuaJIT dump Buffer>。
// 资产布局：[名长 u32][名][nul][补齐至 4][脚长 u32][脚本 ESC LJ ...]
export function extractLuabuilds(data) {
  const MAGIC = [0x1b, 0x4c, 0x4a];
  const assets = new Map();
  let p = 0;
  for (;;) {
    // 找 ESC LJ 并以脚本长边界校验（防正文撞出魔数）
    let at = -1;
    let scriptLen = 0;
    for (;;) {
      at = data.indexOf(Buffer.from(MAGIC), p);
      if (at === -1) return assets;
      if (at >= 12) {
        scriptLen = data.readUInt32LE(at - 4);
        if (scriptLen > 0 && at + scriptLen <= data.length) break;
      }
      p = at + 1;
    }
    // 名字：从脚本长前跳过尾部 0 填充与 nul，再取可打印名，前端以名长 u32 收口
    let q = at - 4;
    while (q > 0 && data[q - 1] === 0) q--;
    let end = q;
    while (
      end > 0 &&
      ((data[end - 1] >= 0x21 && data[end - 1] <= 0x7e) ||
        data[end - 1] === 0x2e)
    )
      end--;
    const name = data.subarray(end, q).toString("latin1");
    if (
      name.length > 0 &&
      name.length < 200 &&
      end >= 4 &&
      data.readUInt32LE(end - 4) === name.length
    ) {
      assets.set(name, Buffer.from(data.subarray(at, at + scriptLen)));
      p = at + scriptLen;
    } else {
      p = at + 1;
    }
  }
}

// 一站式：加密 scripts64 → Map<文件名, dump>
export function unpackScripts64(input) {
  return extractLuabuilds(unwrapUnityFS(decryptScripts64(input)));
}
