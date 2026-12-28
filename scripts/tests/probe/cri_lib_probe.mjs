// libcri_ware_unity.so 动态符号/字符串探针：解析 PT_DYNAMIC 的 dynsym/dynstr，
// 定位解密器符号与数据引用，供 Sofdec1 解密逆向用（只开小窗口反汇编，不整库扫描）。
// 用法: node scripts/tests/probe/cri_lib_probe.mjs <so路径> [符号正则]
import { readFileSync } from "node:fs";

const soPath =
  process.argv[2] ?? ".tmp/apk-extract/lib/arm64-v8a/libcri_ware_unity.so";
const filter = process.argv[3] ?? "decrypt|dpk|sofdec|mana|movie";
const buf = readFileSync(soPath);

// ELF64 program headers
const e_phoff = Number(buf.readBigUInt64LE(0x20));
const e_phentsize = buf.readUInt16LE(0x36);
const e_phnum = buf.readUInt16LE(0x38);
let dyn = null;
for (let i = 0; i < e_phnum; i++) {
  const off = e_phoff + i * e_phentsize;
  const type = buf.readUInt32LE(off);
  if (type === 2)
    dyn = {
      off: Number(buf.readBigUInt64LE(off + 8)),
      size: Number(buf.readBigUInt64LE(off + 0x20)),
    };
}
if (!dyn) throw new Error("无 PT_DYNAMIC");

// 读 dynamic 表
const entries = [];
for (let p = dyn.off; p < dyn.off + dyn.size; p += 16) {
  const tag = Number(buf.readBigUInt64LE(p));
  const val = Number(buf.readBigUInt64LE(p + 8));
  entries.push([tag, val]);
}
const get = (tag) => entries.find(([t]) => t === tag)?.[1];
const symtab = get(6),
  strtab = get(5),
  strsz = get(10);
const gnuHash = get(0x6ffffef5),
  hash = get(4);
console.log(
  `symtab=0x${symtab.toString(16)} strtab=0x${strtab.toString(16)} strsz=${strsz} gnuhash=0x${(gnuHash ?? 0).toString(16)} hash=0x${(hash ?? 0).toString(16)}`,
);

// 从 GNU_HASH 算符号总数
let symCount = 0;
if (gnuHash) {
  const nbuckets = buf.readUInt32LE(gnuHash);
  const symoffset = buf.readUInt32LE(gnuHash + 4);
  const bloomSize = buf.readUInt32LE(gnuHash + 8);
  const bloomShift = buf.readUInt32LE(gnuHash + 12);
  const bucketsOff = gnuHash + 16 + bloomSize * 8;
  let maxBucket = 0;
  for (let i = 0; i < nbuckets; i++)
    maxBucket = Math.max(maxBucket, buf.readUInt32LE(bucketsOff + i * 4));
  // 从最大桶沿链走到底
  let idx = maxBucket;
  const chainsOff = bucketsOff + nbuckets * 4;
  while (true) {
    const v = buf.readUInt32LE(chainsOff + (idx - symoffset) * 4);
    if (v & 1) break;
    idx++;
  }
  symCount = idx + 1;
}
console.log("符号总数≈" + symCount);

const str = (off) => {
  const p = strtab + off;
  const e = buf.indexOf(0, p);
  return buf.toString("latin1", p, e);
};
const syms = [];
for (let i = 0; i < symCount; i++) {
  const p = symtab + i * 24;
  const nameOff = buf.readUInt32LE(p);
  const value = Number(buf.readBigUInt64LE(p + 8));
  const size = buf.readUInt64LE ? 0 : 0;
  const sz = Number(buf.readBigUInt64LE(p + 0x10));
  const name = str(nameOff);
  if (name) syms.push([name, value, sz]);
}
console.log("非空符号=" + syms.length);
const re = new RegExp(filter, "i");
for (const [name, v, sz] of syms.filter(([n]) => re.test(n)))
  console.log(
    `0x${v.toString(16).padStart(6)} sz=0x${sz.toString(16)}  ${name}`,
  );

// 关键错误串引用定位: 在 .rodata 找 "Decryption failure." / "No Dpk." 附近结构
const findStr = (s) => {
  const hits = [];
  let p = 0;
  const pat = Buffer.from(s, "latin1");
  while ((p = buf.indexOf(pat, p)) >= 0) {
    hits.push(p);
    p += 1;
  }
  return hits;
};
for (const s of [
  "E2015042403:Decryption failure.",
  "W2009082601:No Dpk.",
  "CpkMode",
  "DpkItoc",
  "Decrypter_Create",
]) {
  console.log(
    `串 "${s}" @ ` +
      findStr(s)
        .map((p) => "0x" + p.toString(16))
        .join(", "),
  );
}
