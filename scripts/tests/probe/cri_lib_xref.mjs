// libcri_ware_unity.so ADRP+ADD xref 扫描：给定文件内字符串偏移，找代码里引用它的指令对。
// 纯位运算扫描，不反汇编全库（纪律：xref 用字节模式扫描）。
// 用法: node scripts/tests/probe/cri_lib_xref.mjs <so路径> <文件内偏移16进制> ...
import { readFileSync } from "node:fs";

const soPath = process.argv[2];
const targets = process.argv.slice(3).map((s) => parseInt(s, 16));
const buf = readFileSync(soPath);

// PT_LOAD 段: file off -> vaddr
const e_phoff = Number(buf.readBigUInt64LE(0x20));
const entsz = buf.readUInt16LE(0x36);
const n = buf.readUInt16LE(0x38);
const loads = [];
for (let i = 0; i < n; i++) {
  const off = e_phoff + i * entsz;
  const type = buf.readUInt32LE(off);
  if (type === 1)
    loads.push({
      foff: Number(buf.readBigUInt64LE(off + 8)),
      vaddr: Number(buf.readBigUInt64LE(off + 0x10)),
      filesz: Number(buf.readBigUInt64LE(off + 0x20)),
    });
}
console.log(
  "PT_LOAD: " +
    loads
      .map(
        (l) =>
          `f=0x${l.foff.toString(16)} v=0x${l.vaddr.toString(16)} sz=0x${l.filesz.toString(16)}`,
      )
      .join(" | "),
);
const f2v = (f) => {
  const l = loads.find((l) => f >= l.foff && f < l.foff + l.filesz);
  return l ? l.vaddr + (f - l.foff) : null;
};
const v2f = (v) => {
  const l = loads.find((l) => v >= l.vaddr && v < l.vaddr + l.filesz);
  return l ? l.foff + (v - l.vaddr) : null;
};

const code = loads.find((l) => (l.vaddr & 0xfff) === 0 && l.filesz > 0x10000);
for (const tf of targets) {
  const tv = f2v(tf);
  if (tv === null) {
    console.log(`目标 0x${tf.toString(16)} 不在 PT_LOAD 内`);
    continue;
  }
  console.log(`目标文件偏移 0x${tf.toString(16)} → vaddr 0x${tv.toString(16)}`);
  const page = tv & ~0xfff;
  const lo12 = tv & 0xfff;
  // 扫整个文件（代码段）找 ADRP+ADD 引用该页+lo12
  const hits = [];
  for (let p = 0; p < buf.length - 8; p += 4) {
    const insn = buf.readUInt32LE(p);
    if ((insn & 0x9f000000) !== 0x90000000) continue; // ADRP
    const rd = insn & 0x1f;
    const immhi = (insn >> 5) & 0x7ffff;
    const immlo = (insn >> 29) & 3;
    let imm = (immhi << 2) | immlo;
    if (imm & 0x100000) imm -= 0x200000; // 21bit 符号扩展
    const pcV = f2v(p);
    if (pcV === null) continue;
    // imm 符号扩展后乘 4096（勿用 << 12：int32 溢出会把高位正偏移翻成负数）
    const pageV = (pcV & ~0xfff) + imm * 4096;
    if (pageV !== page) continue;
    // 下一条应为 ADD rd2, rd, #lo12（rd2 == rd 且非 ADRP）
    const next = buf.readUInt32LE(p + 4);
    if (
      (next & 0xffc00000) === 0x91000000 &&
      (next & 0x1f) === rd &&
      ((next >> 10) & 0xfff) === lo12
    ) {
      hits.push([p, next]);
    }
  }
  console.log(`引用数: ${hits.length}`);
  for (const [p, next] of hits)
    console.log(
      `  file 0x${p.toString(16)} (vaddr 0x${f2v(p).toString(16)})  adrp/add → 0x${tv.toString(16)}  下条指令 0x${next.toString(16)}`,
    );
}
