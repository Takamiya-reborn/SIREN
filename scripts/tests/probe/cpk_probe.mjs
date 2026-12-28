// CPK 容器体检探针：解析 CPK 头与 CRID 头两个 @UTF 表的全部列名 + 行值，
// 扫全部 @SFV 帧统计明文（00 00 01 start code）分布，并 dump 序列头帧与后续帧头部 hex。
// 用法: node scripts/tests/probe/cpk_probe.mjs <cpk路径|皮肤id>
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const arg = process.argv[2];
if (!arg) {
  console.error(
    "用法: node scripts/tests/probe/cpk_probe.mjs <cpk路径|皮肤id>",
  );
  process.exit(1);
}
const path = existsSync(arg)
  ? arg
  : join(
      ".tmp/bundles",
      arg.endsWith(".cpk")
        ? arg
        : `unlock_${arg}${arg.endsWith(".cpk") ? "" : ".cpk"}`,
    );
const buf = readFileSync(path);
console.log(`文件: ${path}  大小 ${(buf.length / 1024 / 1024).toFixed(2)}MB`);

// ---- @UTF 表解析（大端）。schema 列定义 + data 区按列存值，string 区为字符串池 ----
function parseUtf(base) {
  if (buf.toString("latin1", base, base + 4) !== "@UTF")
    throw new Error(
      `0x${base.toString(16)} 非 @UTF: ${buf.toString("latin1", base, base + 4)}`,
    );
  const size = buf.readUInt32BE(base + 4);
  const rows = buf.readUInt32BE(base + 8);
  const cols = buf.readUInt32BE(base + 0x0c);
  const payload = base + 8;
  // 偏移字段相对 payload 起：schema 0x10 / data 0x14 / string 0x18
  const schemaOff = buf.readUInt32BE(base + 0x10);
  const dataOff = buf.readUInt32BE(base + 0x14);
  const stringOff = buf.readUInt32BE(base + 0x18);
  const schemaBase = payload + schemaOff;
  const stringBase = payload + stringOff;
  const str = (rel) => {
    const p = stringBase + rel;
    const end = buf.indexOf(0, p);
    return buf.toString("latin1", p, end < 0 ? p + 64 : end);
  };
  const columns = [];
  let q = schemaBase;
  while (q < payload + dataOff && buf.readUInt8(q) === 0x70) {
    const flags = buf.readUInt8(q);
    const name = str(buf.readUInt32BE(q + 1));
    const type = buf.readUInt8(q + 5);
    columns.push({ flags, name, type });
    q += 6;
  }
  // 每列在 data 区的取值方式：type 低 4 位 = 值宽/种类
  const readCol = (col, rowOff) => {
    const p = payload + dataOff + rowOff;
    switch (col.type) {
      case 0x00: {
        const v = buf.readUInt32BE(p);
        return { kind: "offset", value: v };
      }
      case 0x10:
        return { kind: "u8", value: buf.readUInt8(p) };
      case 0x11:
        return { kind: "f32", value: buf.readFloatBE(p) };
      case 0x12:
        return { kind: "u16", value: buf.readUInt16BE(p) };
      case 0x14:
        return { kind: "u32", value: buf.readUInt32BE(p) };
      case 0x15:
        return { kind: "f64", value: buf.readDoubleBE(p) };
      case 0x16:
        return { kind: "u64", value: buf.readBigUInt64BE(p) };
      case 0x18:
        return { kind: "data", value: null };
      case 0x1a: {
        const v = buf.readUInt32BE(p);
        return { kind: "string", value: str(v) };
      }
      case 0x1b:
        return { kind: "data", value: null };
      default:
        return { kind: `type0x${col.type.toString(16)}`, value: null };
    }
  };
  const rowsOut = [];
  for (let r = 0; r < rows; r++) {
    // data 区行边界由列累计宽度决定（offset/data 类占 4B）
    const row = {};
    let rowOff = 0;
    for (const col of columns) {
      const v = readCol(col, rowOff);
      row[col.name] = v;
      rowOff +=
        col.type === 0x18 || col.type === 0x1b
          ? 4
          : ({
              0x00: 4,
              0x10: 1,
              0x11: 4,
              0x12: 2,
              0x14: 4,
              0x15: 8,
              0x16: 8,
              0x1a: 4,
            }[col.type] ?? 4);
    }
    rowsOut.push(row);
    if (r === 0) var rowWidth = rowOff;
    else if (rowOff !== rowWidth)
      console.warn(`  行宽不齐: row${r}=${rowOff} row0=${rowWidth}`);
  }
  return { size, rows, cols, columns, rowsOut };
}

const hex = (p, n) =>
  buf
    .subarray(p, p + n)
    .toString("hex")
    .replace(/(..)/g, "$1 ")
    .trim();

// ① CPK 头 @UTF（0x00）
console.log("\n===== CPK 头 @UTF (0x00) =====");
try {
  const cpk = parseUtf(0);
  console.log(`rows=${cpk.rows} cols=${cpk.cols}`);
  for (const row of cpk.rowsOut) {
    const parts = Object.entries(row).map(([k, v]) => {
      let s = `${k}=`;
      if (v.kind === "offset") {
        // offset 类：指向 data 区后续的嵌套 @UTF（TOC/ITOC 等），只报位置
        s += `@0x${v.value.toString(16)}`;
        const nested = payload0(v.value);
        return s + (nested ? "" : "");
      }
      return s + `${v.value}${v.kind === "string" ? "" : ` (${v.kind})`}`;
    });
    console.log(`  ${parts.join("  ")}`);
  }
} catch (e) {
  console.log(`  解析失败: ${e.message}`);
  console.log(`  头部 hex: ${hex(0, 0x40)}`);
}
function payload0(off) {
  const p = 8 + off;
  return buf.toString("latin1", p, p + 4);
}

// ② CRID 头 @UTF（0x1800 头块后跟 @UTF）
console.log("\n===== CRID 头 @UTF (0x1800) =====");
if (buf.toString("latin1", 0x1800, 0x1804) !== "CRID")
  throw new Error("CRID 不在 0x1800");
const cridSize = buf.readUInt32BE(0x1804);
console.log(`CRID 块 size=0x${cridSize.toString(16)}`);
const crid = parseUtf(0x1808);
console.log(`rows=${crid.rows} cols=${crid.cols}`);
console.log(
  `  列: ${crid.columns.map((c) => `${c.name}(0x${c.type.toString(16)})`).join(", ")}`,
);
for (const row of crid.rowsOut) {
  const parts = Object.entries(row).map(
    ([k, v]) =>
      `${k}=${v.kind === "offset" ? `@0x${v.value.toString(16)}` : v.value}`,
  );
  console.log(`  ${parts.join("  ")}`);
}

// ③ @SFV 帧扫描：明文帧（00 00 01）vs 非明文，dump 头部 hex
const BLOCK_TYPES = new Set(["CRID", "@SFV", "@SFA", "@SFB", "SFBF"]);
const isBlock = (q) => {
  if (q < 0 || q > buf.length - 12) return false;
  const size = buf.readUInt32BE(q + 4);
  const hdr = buf.readUInt16BE(q + 8);
  const foot = buf.readUInt16BE(q + 10);
  return (
    BLOCK_TYPES.has(buf.toString("latin1", q, q + 4)) &&
    size >= 12 &&
    size <= buf.length - q &&
    hdr < 0x800 &&
    foot < 0x800
  );
};
let p = 0x1800;
let fi = 0;
const samples = [0, 1, 2, 5];
const stats = { plain: 0, cipher: 0, meta: 0 };
console.log("\n===== @SFV 帧扫描 =====");
while (p < buf.length - 12) {
  if (!isBlock(p)) break;
  const type = buf.toString("latin1", p, p + 4);
  const size = buf.readUInt32BE(p + 4);
  if (type === "@SFV" && size > 12) {
    const hdr = buf.readUInt16BE(p + 8);
    const foot = buf.readUInt16BE(p + 10);
    const payload = buf.subarray(p + 8 + hdr, p + size - foot);
    const plain = payload[0] === 0 && payload[1] === 0 && payload[2] === 1;
    const isSeq = plain && payload[3] === 0xb3;
    if (plain) stats.plain++;
    else if (
      payload[0] === 0x23 ||
      (payload[0] === 0x40 && payload[1] === 0x55)
    )
      stats.meta++;
    else stats.cipher++;
    if (samples.includes(fi) || (!plain && fi < 3) || fi < 3) {
      const tc =
        (payload[3] << 24) |
        (payload[4] << 16) |
        (payload[5] << 8) |
        payload[6];
      console.log(
        `\n帧#${fi} size=${size} hdr=${hdr} foot=${foot} len=${payload.length} ` +
          `明文=${plain} ${isSeq ? "[序列头]" : ""} b3..b6=${tc} 首16B: ${hex(p + 8 + hdr, 16)}`,
      );
      if (fi === 0) console.log(`  帧#0 前 0x60B: ${hex(p + 8 + hdr, 0x60)}`);
    }
    fi++;
  }
  p += size;
}
console.log(
  `\n共 ${fi} 帧: 明文=${stats.plain} 密文=${stats.cipher} 元数据=${stats.meta}`,
);

// ④ 加密区域定位 crib：若序列头帧明文，比较其帧长 vs 后续帧，及首帧是否整帧明文
// （dump 帧#0 尾部 0x40B 与 帧#1 头部 0x40B 对照 MPEG-2 GOP 结构）
p = 0x1800;
let first = null;
while (p < buf.length - 12) {
  if (!isBlock(p)) break;
  const type = buf.toString("latin1", p, p + 4);
  const size = buf.readUInt32BE(p + 4);
  if (type === "@SFV" && size > 12 && !first) {
    const hdr = buf.readUInt16BE(p + 8);
    const foot = buf.readUInt16BE(p + 10);
    first = { payload: buf.subarray(p + 8 + hdr, p + size - foot), size };
  }
  p += size;
}
if (first) {
  console.log(
    `\n帧#0（序列头帧）尾部 0x40B: ${hex(p - 12 - first.size + first.payload.length - 0x40, 0x40)}`,
  );
}
