// scripts64 view 脚本字节码反汇编探针（诊断 CLI，不进测试入口）。
// 用法: node scripts/tests/probe/lua_disasm.mjs <luabuilds 资产名> [模式]
//   模式 struct = 记录流结构解析 + child proto 布局裁决 + 操作码直方图
//   模式 disasm = 伪代码渲染（后续阶段）
// 记录流格式见 scripts/lua/sharecfg.js 头注释（已全量实证）；child proto 布局
// 由本探针以 size 自对账裁决，不预设假设。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const asset = process.argv[2];
const mode = process.argv[3] || "struct";
const CHILD_MODE = Number(process.env.CHILD_MODE || 3);
if (!asset) {
  console.error(
    "用法: node scripts/tests/probe/lua_disasm.mjs <资产名> [struct|disasm]",
  );
  process.exit(1);
}

const root = resolve(import.meta.dirname, "..", "..", "..");
const blobs = readFileSync(resolve(root, ".tmp/luabuilds/blobs.bin"));
const manifest = JSON.parse(
  readFileSync(resolve(root, ".tmp/luabuilds/manifest.json"), "utf8"),
);
const entry = manifest.assets[asset];
if (!entry) {
  console.error(`资产不存在: ${asset}`);
  process.exit(1);
}
const bin = blobs.subarray(entry[0], entry[0] + entry[1]);

// —— 记录流读取器（与 sharecfg.js 同构，独立实现便于自由探查） ——
class Rd {
  constructor(bin, p) {
    this.bin = bin;
    this.p = p;
  }
  uleb() {
    let v = 0;
    let s = 0;
    for (;;) {
      const b = this.bin[this.p++];
      v += (b & 0x7f) * 2 ** s;
      if (!(b & 0x80)) return v;
      s += 7;
      if (s > 35) throw new Error(`uleb 溢出 @0x${(this.p - 1).toString(16)}`);
    }
  }
  str(n) {
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) out[i] = ~(this.bin[this.p + i] ^ i) & 0xff;
    this.p += n;
    return out.toString("utf8");
  }
  scalar() {
    // value 编码（kgc 表项元素 / kn 复用同族）
    const tag = this.uleb();
    if (tag >= 5) return { t: "s", v: this.str(tag - 5) };
    if (tag === 0) return { t: "nil" };
    if (tag === 1) return { t: "b", v: false };
    if (tag === 2) return { t: "b", v: true };
    if (tag === 3) {
      const v = this.uleb();
      return { t: "i", v: v > 0x7fffffff ? v - 0x100000000 : v };
    }
    if (tag === 4) {
      const lo = this.uleb();
      const hi = this.uleb();
      return {
        t: "f",
        v: new Float64Array(new Uint32Array([lo, hi]).buffer)[0],
      };
    }
    throw new Error(`非法 value 标签 ${tag} @0x${(this.p - 1).toString(16)}`);
  }
}

const KNOWN_OPS = {
  0x4e: "GETTAB",
  0x51: "GETFIELD",
  0x4d: "KGC",
  0x06: "KGC_S",
  0x4c: "TNEW",
  0x56: "TSETS",
  0x57: "TSETB",
  0x55: "TSETV",
  0x09: "KNUM",
  0x08: "KSHORT",
  0x2e: "UNM",
  0x32: "RET",
  0x33: "RET1",
  0x4a: "KPRI",
  0x0a: "KPRI2",
  0x25: "CALL",
};

// struct 模式：解析一条 proto 记录体（不含 size 前缀）。childCount 统计闭包数，
// ops 收集操作码直方图。返回后代 proto 列表（含自身）。
function parseProto(rd, depth, stats) {
  // 4B 前缀异或头：flags/numparams/framesize/sizeuv
  const r0 = rd.bin[rd.p];
  const r1 = rd.bin[rd.p + 1];
  const r2 = rd.bin[rd.p + 2];
  const r3 = rd.bin[rd.p + 3];
  const flags = r0;
  const numparams = r0 ^ r1;
  const framesize = r0 ^ r1 ^ r2;
  const sizeuv = r0 ^ r1 ^ r2 ^ r3;
  rd.p += 4;
  return parseProtoBody(rd, depth, stats, {
    flags,
    numparams,
    framesize,
    sizeuv,
  });
}

// 无 4B 头的 proto 体（头字段由调用方传入，child 内联形态用）
function parseProtoBody(rd, depth, stats, head = {}) {
  const start = rd.p;
  const flags = head.flags ?? 0;
  const numparams = head.numparams ?? 0;
  const framesize = head.framesize ?? 0;
  const sizeuv = head.sizeuv ?? 0;
  const sizekn = rd.uleb();
  const sizekgc = rd.uleb();
  const sizebc = rd.uleb();
  const bcStart = rd.p;
  rd.p += sizebc * 4; // bc 段
  rd.p += sizeuv * 2; // uv 段
  const kn = [];
  for (let i = 0; i < sizekn; i++) kn.push(readKn(rd));
  const kgc = [];
  const children = [];
  for (let i = 0; i < sizekgc; i++) {
    const tag = rd.uleb();
    if (tag === 0) {
      // child 引用：布局待裁决（CLI 传 CHILD_MODE 切换假设）
      let ref;
      if (CHILD_MODE === 1) {
        // H3：裸 tag 0，无负载（引用序由流序隐含）
        ref = children.length;
      } else if (CHILD_MODE === 2) {
        // H2：tag 0 后跟 uleb 引用索引
        ref = rd.uleb();
      } else if (CHILD_MODE === 3) {
        // H1：tag 0 后紧跟同构 proto 记录体（含 4B 头），递归解析
        const child = parseProto(rd, depth + 1, stats);
        children.push(child);
        kgc.push({ t: "child", proto: true });
        continue;
      } else if (CHILD_MODE === 4) {
        // H1b：tag 0 后紧跟 proto 体（无 4B 头，直接 sizekn/sizekgc/sizebc 起）
        const child = parseProtoBody(rd, depth + 1, stats);
        children.push(child);
        kgc.push({ t: "child", proto: true });
        continue;
      }
      children.push(ref);
      kgc.push({ t: "child", ref });
    } else if (tag === 1) {
      const nhash = rd.uleb();
      const narray = rd.uleb();
      const arr = [];
      for (let j = 0; j < narray; j++) arr.push(rd.scalar());
      const hash = [];
      for (let j = 0; j < nhash; j++) hash.push([rd.scalar(), rd.scalar()]);
      kgc.push({ t: "tab", arr, hash });
    } else if (tag >= 5) {
      kgc.push({ t: "s", v: rd.str(tag - 5) });
    } else if (tag === 2 || tag === 3) {
      kgc.push({ t: "i64", a: rd.uleb(), b: rd.uleb() });
    } else if (tag === 4) {
      kgc.push({
        t: "complex",
        v: [rd.uleb(), rd.uleb(), rd.uleb(), rd.uleb()],
      });
    } else {
      throw new Error(`非法 kgc 标签 ${tag} @0x${(rd.p - 1).toString(16)}`);
    }
  }
  const bc = [];
  for (let i = 0; i < sizebc; i++) {
    const b0 = bin[bcStart + i * 4];
    const b1 = ~bin[bcStart + i * 4 + 1] & 0xff;
    const b2 = bin[bcStart + i * 4 + 2];
    const b3 = (bin[bcStart + i * 4 + 3] ^ i) & 0xff;
    bc.push({
      op: b0,
      a: b1,
      b: b2,
      c: b3,
      d: b2 | (b3 << 8),
    });
    stats.ops.set(b0, (stats.ops.get(b0) || 0) + 1);
    if (!(b0 in KNOWN_OPS)) stats.unknownOps.add(b0);
  }
  const proto = {
    depth,
    flags,
    numparams,
    framesize,
    sizeuv,
    kn,
    kgc,
    bc,
    children,
    bytes: rd.p - start,
  };
  stats.protoCount++;
  return proto;
}

function readKn(rd) {
  const b = rd.bin[rd.p++];
  const has64 = b & 1;
  let v = b >> 1;
  if (v > 63) {
    v &= 0x3f;
    let sh = 6;
    for (;;) {
      const c = rd.bin[rd.p++];
      v += (c & 0x7f) * 2 ** sh;
      if (!(c & 0x80)) break;
      sh += 7;
    }
  }
  if (!has64) return v;
  return v + rd.uleb() * 2 ** 32;
}

// —— 记录流遍历 ——
if (bin[0] !== 0x1b || bin[1] !== 0x4c || bin[2] !== 0x4a || bin[3] !== 2) {
  console.error("缺少 LuaJIT dump 魔数");
  process.exit(1);
}
console.log(`dumpflags = 0x${bin[4].toString(16)}  CHILD_MODE=${CHILD_MODE}`);
const rd = new Rd(bin, 5);
const stats = { ops: new Map(), unknownOps: new Set(), protoCount: 0 };
let recIdx = 0;
const records = [];
for (;;) {
  const size = rd.uleb();
  if (size === 0) break;
  const start = rd.p;
  try {
    const proto = parseProto(rd, 0, stats);
    const consumed = rd.p - start;
    records.push({ idx: recIdx, size, consumed, proto });
    if (consumed !== size) {
      console.log(
        `记录 ${recIdx}: 对账失败 consumed=${consumed} size=${size}（差 ${consumed - size}）`,
      );
    }
  } catch (e) {
    console.log(
      `记录 ${recIdx}: 解析失败 @0x${rd.p.toString(16)}: ${e.message}`,
    );
    const from = Math.max(start, rd.p - 16);
    const hex = [...bin.subarray(from, Math.min(start + size, rd.p + 16))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ");
    console.log(`   现场偏移 0x${from.toString(16)}: ${hex}`);
    rd.p = start + size;
  }
  recIdx++;
}
console.log(`记录数 ${recIdx}，proto 总数 ${stats.protoCount}`);

// child 布局裁决结论按记录粒度打印
let okRecs = 0;
for (const r of records) if (r.consumed === r.size) okRecs++;
console.log(`size 对账通过记录 ${okRecs}/${records.length}`);

// 操作码直方图
const ops = [...stats.ops.entries()]
  .filter(([op]) => op != null)
  .sort((x, y) => y[1] - x[1]);
console.log("\n操作码直方图:");
for (const [op, n] of ops) {
  const known = KNOWN_OPS[op] ? KNOWN_OPS[op] : "???";
  console.log(
    `  0x${op.toString(16).padStart(2, "0")} ${known.padEnd(8)} × ${n}`,
  );
}

// 顶层 proto 概览
console.log("\n顶层 proto 概览:");
for (const r of records) {
  const p = r.proto;
  console.log(
    `  记录${r.idx}: flags=0x${p.flags.toString(16)} numparams=${p.numparams} framesize=${p.framesize} sizeuv=${p.sizeuv} sizebc=${p.bc.length} sizekn=${p.kn.length} sizekgc=${p.kgc.length} children=${p.children.length}`,
  );
}

// kgc 逐项内容（child 用 C 标记，字符串原文）
const brief = (v) => {
  if (v.t === "child") return "C";
  if (v.t === "s") return JSON.stringify(v.v);
  if (v.t === "tab") return `{arr×${v.arr.length} hash×${v.hash.length}}`;
  return v.t;
};
console.log("\nkgc 逐项:");
for (const r of records) {
  console.log(`  记录${r.idx}: ${r.proto.kgc.map(brief).join(", ") || "(空)"}`);
}
console.log("\nkn:");
for (const r of records) {
  if (r.proto.kn.length)
    console.log(`  记录${r.idx}: ${r.proto.kn.join(", ")}`);
}

// ============ disasm 模式：伪代码渲染 ============
if (mode === "render") {
  // child 绑定：LIFO 栈。记录按流序压栈；parent 的 tag-0（kgc 文件序）逐个弹栈。
  const stack = [];
  const childOf = new Map(); // record idx -> [child record idx...]（kgc 文件序）
  for (const r of records) {
    const nRefs = r.proto.kgc.filter((k) => k.t === "child").length;
    const got = [];
    for (let i = 0; i < nRefs; i++) got.push(stack.pop());
    childOf.set(r.idx, got);
    stack.push(r.idx);
  }

  // 操作码表（handler 反汇编 + 字节码上下文实证；含待定项标注）
  const OPNAMES = {
    0x00: "istc",
    0x01: "isfc",
    0x02: "ist",
    0x03: "isf",
    0x04: "iseqi?",
    0x05: "istt?",
    0x06: "kstr",
    0x07: "kcd",
    0x08: "kshort",
    0x09: "knum",
    0x0a: "kpri",
    0x0b: "nil",
    0x0c: "isltv",
    0x0d: "isgsv",
    0x0e: "gcr1",
    0x0f: "addx1?",
    0x10: "addx2?",
    0x11: "gcr2",
    0x12: "istc2?",
    0x13: "ist2?",
    0x14: "gcr3",
    0x15: "nop",
    0x16: "vmx?",
    0x17: "jmp",
    0x18: "islt_f",
    0x19: "isge_f",
    0x1a: "isle_f",
    0x1b: "isgt_f",
    0x1c: "iseqv",
    0x1d: "isnev",
    0x1e: "iseqs",
    0x1f: "isnes",
    0x20: "iseqn",
    0x21: "isnen",
    0x22: "iseqp",
    0x23: "isnep",
    0x24: "callm",
    0x25: "call",
    0x26: "callmt",
    0x27: "callt",
    0x28: "retm",
    0x29: "itern?",
    0x2a: "catm?",
    0x2b: "setlist?",
    0x2c: "mov",
    0x2d: "not",
    0x2e: "unm",
    0x2f: "len",
    0x30: "addvn_i",
    0x31: "addnv_i",
    0x32: "ret",
    0x33: "ret1",
    0x34: "addvn_f",
    0x35: "subvn_f",
    0x36: "mulvn_f",
    0x37: "divvn_f",
    0x38: "modvn_f",
    0x39: "addnv_f",
    0x3a: "subnv_f",
    0x3b: "mulnv_f",
    0x3c: "divnv_f",
    0x3d: "modnv_f",
    0x3e: "addvv_f",
    0x3f: "subvv_f",
    0x40: "mulvv_f",
    0x41: "divvv_f",
    0x42: "modvv_f",
    0x43: "pow",
    0x44: "cat",
    0x45: "uget",
    0x46: "usetv",
    0x47: "usets",
    0x48: "usetn",
    0x49: "usetp",
    0x4a: "uclo",
    0x4b: "fnew",
    0x4c: "tnew",
    0x4d: "tdup",
    0x4e: "gettab",
    0x4f: "settab",
    0x50: "tgetv",
    0x51: "tgets",
    0x52: "tgeti",
    0x53: "tgetb",
    0x54: "tgetm?",
    0x55: "tsetv",
    0x56: "tsets",
    0x57: "tsetb",
    0x58: "tseti?",
    0x59: "settabup?",
  };

  const fmt = (v) => {
    if (v === null || v === undefined) return "nil";
    if (typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") return String(v);
    if (v.t === "s") return JSON.stringify(v.v);
    if (v.t === "i") return String(v.v);
    if (v.t === "f") return String(v.v);
    if (v.t === "tab") return "{...}";
    return String(v.t);
  };

  function renderProto(p, recIdx, name) {
    const lines = [];
    const params = p.numparams;
    lines.push(
      `-- proto 记录${recIdx} (${name}) numparams=${params} framesize=${p.framesize} sizeuv=${p.sizeuv}`,
    );
    for (let i = 0; i < p.bc.length; i++) {
      const ins = p.bc[i];
      const nm = OPNAMES[ins.op] ?? `op_${ins.op.toString(16)}`;
      // 分支目标：比较族（0x00-0x03/0x18-0x1b/0x1e-0x23 等）2 槽，目标在下一指令 D；
      // jmp (0x17) 目标在本指令 D
      let args = "";
      let target = "";
      if (ins.op === 0x17) {
        const t = i + 1 + ins.d - 0x8000;
        target = `→${t}`;
        args = "";
      } else if (
        (ins.op >= 0x00 && ins.op <= 0x03) ||
        (ins.op >= 0x18 && ins.op <= 0x23) ||
        ins.op === 0x12 ||
        ins.op === 0x13
      ) {
        // 比较族：操作数 R[A] R[D]（待定），跳转目标 = 下一指令的 D
        const nxt = p.bc[i + 1];
        if (nxt && (nxt.op === 0x17 || nxt.d >= 0x8000)) {
          target = ` →${i + 2 + nxt.d - 0x8000}`;
        }
        args = `R${ins.a}, R${ins.d}`;
      }
      const kgcAt = (idx) =>
        idx >= 0 && idx < p.kgc.length ? p.kgc[p.kgc.length - 1 - idx] : null;
      switch (ins.op) {
        case 0x06:
        case 0x07: {
          const k = kgcAt(ins.d);
          args = `R${ins.a} = ${k ? (k.t === "s" ? JSON.stringify(k.v) : "kgc" + ins.d) : "?"}`;
          break;
        }
        case 0x08:
          args = `R${ins.a} = ${(ins.d << 16) >> 16}`;
          break;
        case 0x09:
          args = `R${ins.a} = kn[${ins.d}]=${ins.d < p.kn.length ? fmt(p.kn[ins.d]) : "?"}`;
          break;
        case 0x0a:
          args = `R${ins.a} = ${["nil", "false", "true"][ins.b] ?? "?"}`;
          break;
        case 0x0b:
          args = `R${ins.a}..R${ins.a + ins.d} = nil`;
          break;
        case 0x2c:
          args = `R${ins.a} = R${ins.d}`;
          break;
        case 0x4b:
        case 0x4d: {
          const k = kgcAt(ins.d);
          args = `R${ins.a} = ${k && k.t === "child" ? "closure" : k ? fmt(k) : "?"}`;
          break;
        }
        case 0x4c:
          args = `R${ins.a} = {} (h=${ins.d >> 11}, a=${ins.d & 0x7ff})`;
          break;
        case 0x4e:
        case 0x4f: {
          const k = kgcAt(ins.d);
          args = `${ins.op === 0x4e ? "R" : "R"}${ins.a} ${ins.op === 0x4e ? "=" : "→"} _ENV[${k && k.t === "s" ? JSON.stringify(k.v) : "?"}]`;
          break;
        }
        case 0x51:
        case 0x52:
        case 0x53:
        case 0x54: {
          const k = kgcAt(ins.b);
          args = `R${ins.a} = R${ins.c}[${k && k.t === "s" ? JSON.stringify(k.v) : "kgc" + ins.b}]`;
          break;
        }
        case 0x55:
        case 0x56:
        case 0x57:
        case 0x58: {
          const k = kgcAt(ins.b);
          args = `R${ins.c}[${k && k.t === "s" ? JSON.stringify(k.v) : "kgc" + ins.b}] = R${ins.a}`;
          break;
        }
        case 0x25:
        case 0x24:
        case 0x26:
        case 0x27:
          args = `R${ins.a}(${(ins.d >> 8) - 1} args) → ${ins.b - 1} results`;
          break;
        case 0x32:
        case 0x33:
          args = `R${ins.a}${ins.d > 0 ? `..R${ins.a + ins.d - 1}` : ""}`;
          break;
        case 0x45:
          args = `R${ins.a} = uv[${ins.d}]`;
          break;
        case 0x34:
        case 0x35:
        case 0x36:
        case 0x37:
        case 0x38:
          args = `R${ins.a} = R${ins.c} ${["+", "-", "*", "/", "%"][ins.op - 0x34]} kn[${ins.b}]`;
          break;
        case 0x39:
        case 0x3a:
        case 0x3b:
        case 0x3c:
        case 0x3d:
          args = `R${ins.a} = kn[${ins.b}] ${["+", "-", "*", "/", "%"][ins.op - 0x39]} R${ins.c}`;
          break;
        case 0x3e:
        case 0x3f:
        case 0x40:
        case 0x41:
        case 0x42:
          args = `R${ins.a} = R${ins.c} ${["+", "-", "*", "/", "%"][ins.op - 0x3e]} R${ins.d}`;
          break;
        case 0x30:
        case 0x31:
          args = `R${ins.a} = ${ins.op === 0x30 ? `R${ins.c} + kn[${ins.b}]` : `kn[${ins.b}] + R${ins.c}`}`;
          break;
        case 0x2e:
          args = `R${ins.a} = -R${ins.d}`;
          break;
        case 0x2d:
          args = `R${ins.a} = not R${ins.d}`;
          break;
        case 0x2f:
          args = `R${ins.a} = #R${ins.d}`;
          break;
        case 0x43:
          args = `R${ins.a} = R${ins.c} ^ R${ins.d}`;
          break;
        case 0x44:
          args = `R${ins.a} = concat R${ins.d}..R${ins.c}`;
          break;
        default:
          args = `a=${ins.a} b=${ins.b} c=${ins.c} d=${ins.d}`;
      }
      lines.push(
        `  ${String(i).padStart(3)}  ${nm.padEnd(9)} ${args}${target}`,
      );
    }
    return lines.join("\n");
  }

  // 顶层渲染：先渲染所有非 top 记录（方法体），再渲染 top
  for (const r of records) {
    const kids = childOf.get(r.idx) ?? [];
    const isTop = r.idx === records.length - 1;
    if (isTop) continue;
    console.log(
      renderProto(
        r.proto,
        r.idx,
        `child of ${r.idx + 1}? claimed by later parent`,
      ),
    );
    console.log();
  }
  const top = records[records.length - 1];
  console.log(renderProto(top.proto, top.idx, "TOP (module)"));
  console.log();
  console.log("child 绑定（parent -> [kgc 文件序 children]）:");
  for (const r of records) {
    const kids = childOf.get(r.idx) ?? [];
    if (kids.length) console.log(`  记录${r.idx} -> 记录[${kids.join(", ")}]`);
  }
}
