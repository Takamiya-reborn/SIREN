// LZMA 解码（解码单向，自研实现）：解 scripts64 bundle 的 UnityFS LZMA 数据块。
// UnityFS 数据块形态 = [props 1B][dictSize u32 LE][range 编码流]，解压长度已知
// （blocksinfo 记录在案），解到长度即止；EOS 结束标记（距离 2^32-1）按标准语义识别。
// 算法为 LZMA 公开规格：range coder + 概率模型，模型分表与索引公式按标准布局。

export function lzmaDecompress(data, rawSize) {
  // props 头拆分（LZMA 标准：props = lc + 9*lp + 45*pb），dictSize 小端
  const props = data[0];
  const lc = props % 9;
  const rem = (props / 9) | 0;
  const lp = rem % 5;
  const pb = (rem / 5) | 0;
  let dictSize = 0;
  for (let i = 0; i < 4; i++) dictSize |= data[1 + i] << (i * 8);

  // 概率模型单表（LZMA 标准布局，全部初始化为 1024 = 概率 0.5）
  const litSize = 0x300 << (lc + lp);
  const oIsMatch = litSize;
  const oIsRep = oIsMatch + 192; // isMatch/isRep0Long 按 (state<<4)+posState 寻址（16 档）
  const oIsRepG0 = oIsRep + 12;
  const oIsRepG1 = oIsRepG0 + 12;
  const oIsRepG2 = oIsRepG1 + 12;
  const oIsRep0Long = oIsRepG2 + 12;
  const oPosSlot = oIsRep0Long + 192; // 4 个长度档 × 6bit 树
  const oSpecPos = oPosSlot + 256; // 中距离逆树（posSlot 4..13）
  const oAlign = oSpecPos + 115; // 大距离低 4 位对齐逆树
  const oLen = oAlign + 16; // 匹配长度（choice + low/mid/high）
  const oRepLen = oLen + 514; // rep 匹配长度
  const probs = new Uint16Array(oRepLen + 514);
  probs.fill(1024);

  // range coder：code 预读 4 字节（流首字节恒 0，随读随弃），range 满 32 位起步
  let p = 5;
  let code = 0;
  for (let i = 0; i < 5; i++) code = (code << 8) | data[p++];
  let range = -1; // 0xFFFFFFFF（int32）

  // 单 bit 解码：概率区间二分 + 自适应更新 + 不足 24 位时字节归一化
  function decodeBit(i) {
    const prob = probs[i];
    const bound = (range >>> 11) * prob;
    let bit;
    if (code >>> 0 < bound) {
      range = bound;
      probs[i] = prob + ((2048 - prob) >>> 5);
      bit = 0;
    } else {
      range -= bound;
      code -= bound;
      probs[i] = prob - (prob >>> 5);
      bit = 1;
    }
    if ((range & 0xff000000) === 0) {
      code = (code << 8) | data[p++];
      range <<= 8;
    }
    return bit;
  }

  // 直读位解码：不走概率模型，纯区间二分（大距离高位段）
  function decodeDirectBits(n) {
    let result = 0;
    for (let i = 0; i < n; i++) {
      range >>>= 1;
      if (code >>> 0 >= range >>> 0) {
        code -= range;
        result = (result << 1) | 1;
      } else {
        result <<= 1;
      }
      if ((range & 0xff000000) === 0) {
        code = (code << 8) | data[p++];
        range <<= 8;
      }
    }
    return result;
  }

  // n 位二叉树解码（高位先出）
  function treeDecode(base, bits) {
    let m = 1;
    for (let i = 0; i < bits; i++) m = (m << 1) | decodeBit(base + m);
    return m - (1 << bits);
  }

  // n 位逆树解码（低位先出，specPos/align 用）
  function treeReverse(base, bits) {
    let m = 1;
    let sym = 0;
    for (let i = 0; i < bits; i++) {
      const bit = decodeBit(base + m);
      m = (m << 1) | bit;
      sym |= bit << i;
    }
    return sym;
  }

  // 长度档解码：choice0=低档(2..9)、choice1=0 中档(10..17)、否则高档(18..273)；
  // 低/中档含 posState 上下文
  function decodeLen(base, posState) {
    if (decodeBit(base) === 0) return treeDecode(base + 2 + (posState << 3), 3);
    if (decodeBit(base + 1) === 0)
      return 8 + treeDecode(base + 130 + (posState << 3), 3);
    return 16 + treeDecode(base + 258, 8);
  }

  const dictCheck = dictSize || 1;
  const out = new Uint8Array(rawSize);
  const posStateMask = (1 << pb) - 1;
  const litPosMask = (1 << lp) - 1;
  let outPos = 0;
  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;

  while (outPos < rawSize) {
    const posState = outPos & posStateMask;
    if (decodeBit(oIsMatch + (state << 4) + posState) === 0) {
      // 字面量：上下文档 = (输出位置 lp 位 + 上一字节 lc 位)，档内 0x300 概率子表
      const litBase =
        (((outPos & litPosMask) << lc) +
          ((outPos > 0 ? out[outPos - 1] : 0) >>> (8 - lc))) *
        0x300;
      let symbol = 1;
      if (state >= 7) {
        // 匹配后字面量：按 rep0 处期望字节逐位对齐，分歧后转普通字面量树收尾
        let matchByte = out[outPos - rep0 - 1];
        do {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte = (matchByte << 1) & 0xff;
          const bit = decodeBit(litBase + ((1 + matchBit) << 8) + symbol);
          symbol = (symbol << 1) | bit;
          if (matchBit !== bit) {
            while (symbol < 0x100)
              symbol = (symbol << 1) | decodeBit(litBase + symbol);
            break;
          }
        } while (symbol < 0x100);
      } else {
        do symbol = (symbol << 1) | decodeBit(litBase + symbol);
        while (symbol < 0x100);
      }
      const byte = symbol & 0xff;
      out[outPos++] = byte;
      // 字面量状态迁移：match 后进入 rep 系状态域
      state = state < 4 ? 0 : state - (state < 10 ? 3 : 6);
    } else {
      let len;
      if (decodeBit(oIsRep + state) === 1) {
        // rep 系：复用最近距离栈
        len = 0;
        if (decodeBit(oIsRepG0 + state) === 0) {
          if (decodeBit(oIsRep0Long + (state << 4) + posState) === 0) {
            // shortrep：单字节自引用
            state = state < 7 ? 9 : 11;
            len = 1;
          }
        } else {
          let dist;
          if (decodeBit(oIsRepG1 + state) === 0) dist = rep1;
          else {
            if (decodeBit(oIsRepG2 + state) === 0) dist = rep2;
            else {
              dist = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        if (len === 0) {
          len = 2 + decodeLen(oRepLen, posState);
          state = state < 7 ? 8 : 11;
        }
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = 2 + decodeLen(oLen, posState);
        state = state < 7 ? 7 : 10;
        // 新距离：posSlot 6bit 树按长度分档；小距离直出，中距离 specPos 逆树补位，
        // 大距离直读位（低 4 位走 align 逆树）；2^32-1 为 EOS 结束标记
        const posSlot = treeDecode(
          oPosSlot + ((len <= 5 ? len - 2 : 3) << 6),
          6,
        );
        if (posSlot >= 4) {
          const numDirectBits = (posSlot >> 1) - 1;
          rep0 = (2 | (posSlot & 1)) << numDirectBits;
          if (posSlot < 14) {
            rep0 += treeReverse(oSpecPos + rep0 - posSlot - 1, numDirectBits);
          } else {
            rep0 += decodeDirectBits(numDirectBits - 4) << 4;
            rep0 += treeReverse(oAlign, 4);
            if (rep0 < 0) {
              if (rep0 === -1) break;
              throw new Error("LZMA 距离越界");
            }
          }
        } else {
          rep0 = posSlot;
        }
      }
      if (rep0 >= outPos || rep0 >= dictCheck) throw new Error("LZMA 距离越界");
      const src = outPos - rep0 - 1;
      // 匹配串复制：不重叠段原生拷贝，重叠段（自引用游程）逐字节
      if (rep0 >= len) out.copyWithin(outPos, src, src + len);
      else for (let i = 0; i < len; i++) out[outPos + i] = out[src + i];
      outPos += len;
    }
  }
  // EOS 提前结束时余量由调用方按 blocksinfo 记录的长度兜底
  return out;
}
