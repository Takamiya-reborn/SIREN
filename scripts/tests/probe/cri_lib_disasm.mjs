// libcri_ware_unity.so 容错反汇编：capstone 失败时跳过 4 字节续跑（只开小窗口）。
// 用法: node scripts/tests/probe/cri_lib_disasm.mjs <so路径> <文件偏移hex> <字节数hex>
import { readFileSync } from "node:fs";
import capstoneFactory from "@alexaltea/capstone-js";

const soPath = process.argv[2];
const off = parseInt(process.argv[3], 16);
const size = parseInt(process.argv[4] ?? "0x100", 16);
const buf = readFileSync(soPath);
const cs = await capstoneFactory();
const md = new cs.Capstone(cs.ARCH_ARM64, cs.MODE_LITTLE_ENDIAN);

let p = off;
const end = off + size;
while (p < end) {
  const chunk = buf.subarray(p, end);
  let ins;
  try {
    const arr = md.disasm(chunk, p);
    if (!arr.length) throw new Error("empty");
    ins = arr;
  } catch {
    // 跳过 4 字节
    console.log(
      `0x${p.toString(16)}:\t<bad>\t${buf.readUInt32LE(p).toString(16).padStart(8, "0")}`,
    );
    p += 4;
    continue;
  }
  for (const i of ins) {
    const addr = Number(i.address);
    console.log(`0x${addr.toString(16)}:\t${i.mnemonic}\t${i.op_str}`);
    p = addr + i.size;
  }
}
md.close();
