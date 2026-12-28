// CPK 解锁动画解密（originsource/cpk/unlock_<id>.cpk，Sofdec1 容器）：
// libcri_ware_unity.so 0x4654c 解密器（mode=1）的还原。
// key 串 = CriMgr.lua DecrypterConfig.key（十进制），直 parse 成 64 位：
//   key64 = 十进制串直读；托管/原生两侧各 ^ 0xD47EB533AEF7E5 相互抵消，无需额外变换。
// 表展开 0x461f8：T1[32] = key 字节算术混合、T2 = ~T1（逐字节取反）。
// 块解析 0x1aeda0/0x1aeb8c：payload = block+8+hdr（hdr = block[9] 单字节），
// outLen = size - hdr - foot（foot = 大端 u16 @+0xA）。
// 解密（全部 payload 相对偏移）：
//   loop1: payload[0x140, outLen) 按 32 字节块滚动 XOR——块 0 密钥流 = T2，
//          块 b+1[j] = T2[j] ^ 前块明文[j]（CBC 式链，表逐块重算）
//   loop2: payload[0x40, 0x140) 按 16 字节块 SA/SB 链（T1 前后两半做种子），
//          链材料 = payload[0x140, 0x240) 的 loop1 明文，交替 ^= 后回写本块
//   [0, 0x40) 明文头；outLen < 0x240 的帧不满足解密门槛（outLen-0x40 ≥ 0x200），
//   保持原样——实测这类帧全是容器元数据（@UTF 表 / #HEADER END 等标记）
// 产物 = 各视频帧 payload 顺序拼接的 MPEG-2 裸流（无 @SFA/@SFB 音频轨）

const DEFAULT_KEY = "621561580448882";

/** key 字节算术混合表 T1 与其逐字节取反 T2（0x461f8 指令逐条对应） */
export function expandKeyTables(keyString = DEFAULT_KEY) {
  const w = (v) => v | 0;
  const strb = (v) => (v | 0) & 0xff;
  const K = BigInt(keyString);
  const kb = (n) => Number((K >> BigInt(n * 8)) & 0xffn);
  const k0 = kb(0), k1 = kb(1), k2 = kb(2), k3 = kb(3);
  const k4 = kb(4), k5 = kb(5), k6 = kb(6);
  const n0 = w(~k0), n1 = w(~k1), n2 = w(~k2);
  const v3 = w(k3 - 0x34), v4 = w(k4 - 7), v5 = k5 ^ 0x13, v6 = w(k6 + 0x61);

  const T1 = new Array(32).fill(0);
  T1[0] = strb(k0);
  T1[1] = strb(k1);
  T1[2] = strb(k2);
  T1[3] = strb(v3);
  T1[4] = strb(v4);
  T1[5] = strb(v5);
  T1[6] = strb(v6);
  T1[7] = strb(n0);
  T1[8] = strb(w(k2 + k1));
  T1[9] = strb(w(k1 - n0));
  T1[10] = strb(n2);
  T1[11] = strb(n1);
  T1[12] = strb(w(w(k1 - n0) + n1));
  T1[13] = strb(w(w(k2 + k1) - v3));
  T1[14] = strb(~T1[13]);
  T1[15] = strb(w(k1 - k2));
  T1[16] = strb(w(k2 * 2));
  T1[17] = strb(w(~(k0 ^ w(k2 * 2))));
  T1[18] = strb(~w(k1 - k2));
  T1[19] = strb(v3 ^ 0x10);
  T1[20] = strb(w(k4 - 0x39));
  T1[21] = strb(w(v5 - 0x13));
  T1[22] = strb(v6 ^ 0xf3);
  T1[23] = strb(w(w(v3 ^ 0x10) - w(k1 - k2)));
  T1[24] = strb(w(w(v5 - 0x13) + n0));
  T1[25] = strb(w(0x21 - w(v3 ^ 0x10)));
  T1[26] = strb(w(T1[23] ^ w(k4 - 0x39)));
  T1[27] = strb(w(T1[22] * 2));
  T1[28] = strb(w(T1[23] + 0x44));
  T1[29] = strb(w(v3 + v4));
  T1[30] = strb(w(v5 - T1[22]));
  T1[31] = strb(w(w(v3 + v4) ^ w(v3 ^ 0x10)));
  const T2 = T1.map((v) => strb(~v));
  return { T1, T2 };
}

// USM 块魔数（块扫描白名单）；size 字段不含 8 字节 prologue（块总长 = size + 8）
const BLOCK_TYPES = new Set(["CRID", "@SFV", "@SFA", "@SFB", "SFBF"]);
const isBlock = (cpk, q) => {
  if (q < 0 || q > cpk.length - 12) return false;
  const size = cpk.readUInt32BE(q + 4);
  const hdr = cpk[q + 9];
  const foot = cpk.readUInt16BE(q + 0xa);
  return (
    BLOCK_TYPES.has(cpk.toString("latin1", q, q + 4)) &&
    size >= 4 && size <= cpk.length - q - 8 && hdr < 0x80 && foot < 0x800
  );
};

/** 单帧解密（0x4654c 双阶段链），in/out 同一 buffer 就地变换 */
function decryptFrame(buf, outLen, T1, T2) {
  const tableA = T2.slice();
  for (let base = 0x140; base < outLen; base += 32) {
    for (let j = 0; j < 32 && base + j < outLen; j++) {
      const q = base + j;
      const plain = buf[q] ^ tableA[j];
      buf[q] = plain;
      tableA[j] = T2[j] ^ plain;
    }
  }
  const SA = T1.slice(0, 16);
  const SB = T1.slice(16, 32);
  for (let k = 0; k < 16; k++) {
    const d = k % 2 === 0 ? SA : SB;
    for (let j = 0; j < 16; j++) {
      d[j] ^= buf[0x140 + 16 * k + j];
      buf[0x40 + 16 * k + j] ^= d[j];
    }
  }
}

/**
 * 解密 unlock CPK 主体为 MPEG-2 裸流。
 * @returns {Buffer} ES（视频帧 payload 按序拼接；元数据块与小帧不入流）
 */
export function decryptUnlockCpk(cpk, keyString = DEFAULT_KEY) {
  const { T1, T2 } = expandKeyTables(keyString);
  const chunks = [];
  let p = 0x1800;
  while (p < cpk.length - 12) {
    if (!isBlock(cpk, p)) {
      const next = cpk.indexOf(Buffer.from("@SFV", "latin1"), p + 1);
      if (next < 0 || !isBlock(cpk, next)) break;
      p = next;
    }
    const size = cpk.readUInt32BE(p + 4);
    if (cpk.toString("latin1", p, p + 4) === "@SFV" && size > 4) {
      const hdr = cpk[p + 9];
      const foot = cpk.readUInt16BE(p + 0xa);
      const off = p + 8 + hdr;
      const outLen = size - hdr - foot;
      const magic = cpk.toString("latin1", off, off + 4);
      // 元数据块（@UTF 表 / # 标记）与门槛以下小帧不入 ES；其余解密
      if (magic !== "@UTF" && cpk[off] !== 0x23) {
        const buf = Buffer.from(cpk.subarray(off, off + outLen));
        if (outLen >= 0x240) decryptFrame(buf, outLen, T1, T2);
        chunks.push(buf);
      }
    }
    p += size + 8;
  }
  return Buffer.concat(chunks);
}
