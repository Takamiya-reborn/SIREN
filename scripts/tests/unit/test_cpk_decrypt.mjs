// CPK 解锁动画解密单测：key 展开表、USM 块扫描（hdr/foot 变体、元数据块与小帧旁路）、
// 0x4654c 双阶段链还原（loop1 T2 滚动链 + loop2 T1 SA/SB 链）。
// 合成 CPK 自建帧体：加密侧按规格独立推导密钥流（块 b+1 = T2 ^ 前块明文、SA/SB 交替
// ^= 链材料），与解密实现互为对照，不共享加密代码路径。
import { suite } from "../helpers/suite.mjs";
import { expandKeyTables, decryptUnlockCpk } from "../../extract/cpk.js";

const { eq, section, finish } = suite("cpk decrypt");

const KEY = "621561580448882";
const { T1, T2 } = expandKeyTables(KEY);

section("key 展开表");
eq("T1 长度 32", T1.length, 32);
eq("T2 = T1 逐字节取反", T2, T1.map((v) => (~v & 0xff)));

// ---- 合成帧加密（规格直推，非调用解密实现）----
// loop1: cipher[0x140..] 块 b 密钥流 = T2（块 0）/ T2 ^ 原明文块 b-1（块 b+1）
// loop2: cipher[0x40,0x140) 16B 块，SA/SB（T1 前后两半）交替 ^= 原明文 [0x140,0x240)
function encryptFrame(payload, T1t, T2t) {
  const outLen = payload.length;
  const buf = Buffer.from(payload);
  let prev = null; // 前一 32B 块的原始明文（块内相对索引）
  for (let base = 0x140; base < outLen; base += 32) {
    for (let j = 0; j < 32 && base + j < outLen; j++) {
      const ks = prev === null ? T2t[j] : T2t[j] ^ prev[j];
      buf[base + j] ^= ks;
    }
    prev = payload.subarray(base, base + 32);
  }
  const SA = T1t.slice(0, 16);
  const SB = T1t.slice(16, 32);
  for (let k = 0; k < 16; k++) {
    const d = k % 2 === 0 ? SA : SB;
    for (let j = 0; j < 16; j++) {
      d[j] ^= payload[0x140 + 16 * k + j];
      buf[0x40 + 16 * k + j] ^= d[j];
    }
  }
  return buf;
}

// USM 块封装（size 不含 8 字节 prologue）：[magic4 | size4 BE | hdr 区 | payload | foot 尾]，
// 块总长 = size + 8，payload = block+8+hdr。hdr 区 = block[8..8+hdr)，hdr 计数在 block[9]
// 且计数字节自身算在 hdr 区内，故 hdr ≥ 2（与真机块一致）
function buildBlock(magic, payload, hdrExtra = 0, footLen = 0) {
  const hdr = 2 + hdrExtra;
  const size = hdr + payload.length + footLen;
  const block = Buffer.alloc(size + 8);
  block.write(magic, 0, "latin1");
  block.writeUInt32BE(size, 4);
  block[8] = 0;
  block[9] = hdr;
  block.writeUInt16BE(footLen, 0xa);
  payload.copy(block, 8 + hdr);
  return block;
}

// 帧明文：0x40 头区 + 0x100 中区（loop2 目标）+ 0x100+ 数据区（loop1 目标），字节可辨识
function makePlain(outLen, seed) {
  const buf = Buffer.alloc(outLen);
  for (let i = 0; i < outLen; i++) buf[i] = (seed + i * 7) & 0xff;
  buf[0] = 0x00; buf[1] = 0x00; buf[2] = 0x01; buf[3] = 0x00; // 图像头形态
  return buf;
}

// 合成 CPK：0x1800 前导 + CRID 块 + 视频帧×2（大）+ 小帧 + @UTF 元数据块 + # 元数据块
function buildCpk() {
  const parts = [];
  parts.push(Buffer.alloc(0x1800)); // 头部前导（扫描起点）
  parts.push(buildBlock("CRID", Buffer.alloc(0x30)));
  const big1 = makePlain(0x239c, 0x10);
  const big2 = makePlain(0x300, 0x80);
  const small = makePlain(0x1c8, 0xc0); // 低于 0x240 门槛：不解密原样入流
  parts.push(buildBlock("@SFV", encryptFrame(big1, T1, T2)));
  parts.push(buildBlock("@SFV", encryptFrame(big2, T1, T2)));
  parts.push(buildBlock("@SFV", small));
  parts.push(buildBlock("@SFV", Buffer.from("@UTF" + "0".repeat(0x100)), 4));
  parts.push(buildBlock("@SFV", Buffer.from("#METADATA END" + " ".repeat(0x20)), 2, 8));
  const cpk = Buffer.concat(parts);
  return { cpk, expected: [big1, big2, small] };
}

section("块扫描与解密还原");
{
  const { cpk, expected } = buildCpk();
  const es = decryptUnlockCpk(cpk, KEY);
  const want = Buffer.concat(expected);
  eq("ES 总长 = 视频帧 payload 拼接", es.length, want.length);
  eq("解密逐字节还原", es.subarray(0, 0x240).toString("hex"), want.subarray(0, 0x240).toString("hex"));
  eq("解密中段还原", es.subarray(0x239c, 0x239c + 0x100).toString("hex"), want.subarray(0x239c, 0x239c + 0x100).toString("hex"));
  eq("小帧原样保留", es.subarray(0x239c + 0x300, 0x239c + 0x300 + 0x40).toString("hex"), want.subarray(0x239c + 0x300, 0x239c + 0x300 + 0x40).toString("hex"));
}

section("区段边界（0x40 / 0x140 / 0x240）");
{
  // 单帧定制明文：三区段各放独立标记，解密后标记必须原位且值正确
  const outLen = 0x240;
  const plain = Buffer.alloc(outLen);
  plain[0x3f] = 0xaa; // 明文头区末字节（不加密）
  plain[0x40] = 0xbb; // loop2 区首字节
  plain[0x13f] = 0xcc; // loop2 区末字节
  plain[0x140] = 0xdd; // loop1 区首字节（块 0 密钥流 = T2）
  plain[0x23f] = 0xee; // loop1 区末字节
  const { cpk } = (() => {
    const parts = [Buffer.alloc(0x1800), buildBlock("CRID", Buffer.alloc(0x10)), buildBlock("@SFV", encryptFrame(plain, T1, T2))];
    return { cpk: Buffer.concat(parts) };
  })();
  const es = decryptUnlockCpk(cpk, KEY);
  eq("明文头区不动", es[0x3f], 0xaa);
  eq("loop2 区还原首字节", es[0x40], 0xbb);
  eq("loop2 区还原末字节", es[0x13f], 0xcc);
  eq("loop1 区还原首字节", es[0x140], 0xdd);
  eq("loop1 区还原末字节", es[0x23f], 0xee);
  eq("ES 只含该帧", es.length, outLen);
}

section("滚动链跨块传播");
{
  // 块 0 埋非零明文：若解密侧滚动链断裂（块 b+1 未用 T2 ^ 前块明文），块 1 起必然错位
  const outLen = 0x300;
  const plain = makePlain(outLen, 0x5a);
  const { cpk } = (() => {
    const parts = [Buffer.alloc(0x1800), buildBlock("CRID", Buffer.alloc(0x10)), buildBlock("@SFV", encryptFrame(plain, T1, T2))];
    return { cpk: Buffer.concat(parts) };
  })();
  const es = decryptUnlockCpk(cpk, KEY);
  eq("块 0（0x140-0x160）", es.subarray(0x140, 0x160).toString("hex"), plain.subarray(0x140, 0x160).toString("hex"));
  eq("块 1（0x160-0x180）", es.subarray(0x160, 0x180).toString("hex"), plain.subarray(0x160, 0x180).toString("hex"));
  eq("块 4（0x1c0-0x1e0）", es.subarray(0x1c0, 0x1e0).toString("hex"), plain.subarray(0x1c0, 0x1e0).toString("hex"));
}

finish();
