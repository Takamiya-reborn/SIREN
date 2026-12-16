// sharecfgdata 表解码（平台无关）：解码设备侧 sharecfgdata/<表名> bundle 里的
// LuaJIT 自定义 dump 记录流，产出 { 条目id -> 表对象 } 映射。本模块不做文件 I/O，
// 缓冲来源由调用方提供（CLI 读 .tmp/bundles 缓存，移动端运行时读取）。
//
// 文件布局（libtolua.so bcread/proto 解析器语义，经 handler 反汇编与全量记录对账实证）：
//   body = { [uleb size][记录] }* + [0x00] 终止
//   记录 = [4B 前缀异或头（h3 = sizeuv）] + uleb sizekn/sizekgc/sizebc
//        + bc(sizebc*4B) + uv(sizeuv*2B) + kn(sizekn 项) + kgc(sizekgc 项)
//   bc 指令四字节 op/A/B/C：A = ~b1、C = b3 ^ 指令序号，D = B|C<<8；
//   操作码 -> handler 映射取自 0x8fc70 处 u16 偏移表（90 项，handler = 0x2ba50 + off）。
//   kgc 按 VM 负索引访问：kgc[-(B+1)] = 文件序倒数第 B+1 项（末项在前）。
//
// 数据表记录用到的操作码语义（全部经 handler 反汇编实证）：
//   0x4e GETTAB   R[A] = _ENV[kgc[B]]
//   0x51 GETFIELD R[A] = R[C][kgc[B]]
//   0x4d KGC      R[A] = kgc[B]（表取可变副本，字符串取引用）
//   0x4c TNEW     R[A] = 新表（asize = D&0x7ff，hsize = D>>11）
//   0x56 TSETS    R[C][kgc[B]] = R[A]
//   0x57 TSETB    R[C][B] = R[A]（整数键）
//   0x55 TSETV    R[C][R[B]] = R[A]（整数键取自寄存器；根赋值写 _ENV 链）
//   0x09 KNUM     R[A] = kn[B]
//   0x32 RET      记录结束
//   0x4a KPRI     R[A] = nil/false/true（B: 0/1/2）——预留，当前数据未出现
//
// kn 值 = uleb 编码的 int32（>0x7fffffff 按补码还原）；kgc/value 标签：
//   0=nil 1=false 2=true 3=int32 4=double(低32|高32<<32 位型) >=5=字符串(len-5)，
//   字符串 payload[i] = ~(密文[i] ^ i)，文本 UTF-8。

// _ENV 占位表：记录只经 _G.pg.base.<表名> 链取目标表再赋值，字段访问按需下探；
// 占位表仅作赋值宿主，真正产物是根赋值写入的值。用 Map 原型挂标记避免污染键空间。
function placeholder(path) {
  const inner = new Map();
  const t = new Proxy(inner, {
    get(_t, key) {
      if (key === "__isSharecfgPlaceholder") return true;
      if (typeof key !== "string") return undefined;
      if (!inner.has(key)) inner.set(key, placeholder([...path, key]));
      return inner.get(key);
    },
    set(_t, key, value) {
      inner.set(key, value);
      return true;
    },
  });
  return t;
}

function isPlaceholder(v) {
  return (
    typeof v === "object" && v !== null && v.__isSharecfgPlaceholder === true
  );
}

class Reader {
  constructor(bin) {
    this.bin = bin;
    this.p = 0;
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
  bytes(n) {
    if (this.p + n > this.bin.length)
      throw new Error(`EOF @0x${this.p.toString(16)}`);
    const r = this.bin.subarray(this.p, this.p + n);
    this.p += n;
    return r;
  }
  // 字符串 payload 解码 = ~(密文[i] ^ i)
  str(n) {
    const out = Buffer.alloc(n);
    for (let i = 0; i < n; i++) out[i] = ~(this.bin[this.p + i] ^ i) & 0xff;
    this.p += n;
    return out;
  }
}

// value/kgc 共用的标量编码
function readScalar(rd) {
  const tag = rd.uleb();
  if (tag >= 5) return { t: "s", s: rd.str(tag - 5) };
  if (tag === 0) return { t: "nil" };
  if (tag === 1) return { t: "b", v: false };
  if (tag === 2) return { t: "b", v: true };
  if (tag === 3) {
    const v = rd.uleb();
    return { t: "i", v: v > 0x7fffffff ? v - 0x100000000 : v };
  }
  if (tag === 4) {
    const lo = rd.uleb();
    const hi = rd.uleb();
    const buf = new ArrayBuffer(8);
    new Uint32Array(buf)[0] = lo;
    new Uint32Array(buf)[1] = hi;
    return { t: "f", v: new Float64Array(buf)[0] };
  }
  throw new Error(`非法 value 标签 ${tag} @0x${(rd.p - 1).toString(16)}`);
}

function readKgc(rd) {
  const tag = rd.uleb();
  if (tag >= 5) return { t: "s", s: rd.str(tag - 5) };
  if (tag === 0) return { t: "child" };
  if (tag === 1) {
    const nhash = rd.uleb();
    const narray = rd.uleb();
    const arr = [];
    for (let i = 0; i < narray; i++) arr.push(readScalar(rd));
    const hash = [];
    for (let i = 0; i < nhash; i++) hash.push([readScalar(rd), readScalar(rd)]);
    // 数组段首槽恒为 nil 占位（Lua 1-based 的 0 号槽），有效元素从 1 起
    return { t: "tab", nhash, narray, arr, hash };
  }
  if (tag === 2 || tag === 3) {
    const a = rd.uleb();
    const b = rd.uleb();
    return { t: "i64", a, b };
  }
  if (tag === 4) {
    const v = [rd.uleb(), rd.uleb(), rd.uleb(), rd.uleb()];
    return { t: "complex", v };
  }
  throw new Error(`非法 kgc 标签 ${tag} @0x${(rd.p - 1).toString(16)}`);
}

function readKn(rd) {
  const b = rd.bin[rd.p++];
  const has64 = b & 1;
  let v = b >> 1;
  if (v > 63) {
    v &= 0x3f;
    let sh = 6; // 首个续读组移位 6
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

function scalarValue(v) {
  switch (v.t) {
    case "s":
      return v.s.toString("utf8");
    case "nil":
      return null;
    case "b":
      return v.v;
    case "i":
      return v.v;
    case "f":
      return v.v;
    case "i64":
      return BigInt(v.a) | (BigInt(v.b) << 32n);
    case "complex":
      return v.v;
    default:
      throw new Error(`未支持的标量 ${v.t}`);
  }
}

// 运行期表：数组段 + 哈希段统一读写（对齐 Lua 表语义，数组键从 1 起）
function runtimeFromKgc(tab) {
  if (tab.t !== "tab") throw new Error("KGC 常量不是表");
  const arr = [];
  for (let i = 1; i < tab.narray; i++) arr[i] = runtimeValue(tab.arr[i]);
  const hash = new Map();
  for (const [k, v] of tab.hash)
    hash.set(k.t === "s" ? k.s.toString("utf8") : k.v, runtimeValue(v));
  return { arr, hash };
}

function runtimeValue(v) {
  if (v.t === "tab") return runtimeFromKgc(v);
  if (v.t === "s") return { s: v.s.toString("utf8") };
  return { prim: scalarValue(v) };
}

function rtGet(t, key) {
  if (isPlaceholder(t)) return t[key];
  if (typeof key === "number") return t.arr[key] ?? null;
  return t.hash.get(key) ?? null;
}

function rtSet(t, key, value) {
  if (isPlaceholder(t)) {
    t[key] = value;
    return;
  }
  if (typeof key === "number") {
    t.arr[key] = value;
    return;
  }
  t.hash.set(key, value);
}

function rtToJs(v) {
  if (v === null || v === undefined) return null;
  if (v.s !== undefined) return v.s;
  if (v.prim !== undefined) return v.prim;
  const out = {};
  for (let i = 1; i < v.arr.length; i++) {
    if (v.arr[i] !== undefined) out[i] = rtToJs(v.arr[i]);
  }
  for (const [k, val] of v.hash) out[k] = rtToJs(val);
  // 纯数组表压缩为 JS 数组（键恰为 1..n）
  const keys = Object.keys(out);
  if (keys.length > 0 && keys.every((k, i) => Number(k) === i + 1)) {
    return keys.map((k) => out[k]);
  }
  return out;
}

// _ENV：_G.pg.base.<表名> 链按需下探
function makeEnv() {
  const env = placeholder(["_ENV"]);
  env._G = env;
  env.pg = placeholder(["pg"]);
  env.pg.base = placeholder(["pg", "base"]);
  return env;
}

// 模拟执行单条记录 -> { id, value }（id 为根赋值的整数键，value 为写入的表）
function runRecord(bc, kn, kgcList) {
  const nkgc = kgcList.length;
  const kgc = (b) => kgcList[nkgc - 1 - b];
  const env = makeEnv();
  const regs = new Array(16).fill(null);
  let rootValue = null;
  let rootId = null;

  for (let i = 0; i < bc.length / 4; i++) {
    const op = bc[i * 4];
    const a = ~bc[i * 4 + 1] & 0xff;
    const b = bc[i * 4 + 2];
    const c = (bc[i * 4 + 3] ^ i) & 0xff;
    const d = b | (c << 8);
    switch (op) {
      case 0x4e: {
        // GETTAB R[A] = _ENV[kgc[B]]
        const key = kgc(b);
        if (key.t !== "s") throw new Error(`GETTAB 键非法 @指令${i}`);
        regs[a] = env[key.s.toString("utf8")];
        break;
      }
      case 0x51: {
        // GETFIELD R[A] = R[C][kgc[B]]
        const key = kgc(b);
        if (key.t !== "s") throw new Error(`GETFIELD 键非法 @指令${i}`);
        const t = regs[c];
        if (!isPlaceholder(t))
          throw new Error(`GETFIELD 宿主非 _ENV 链 @指令${i}`);
        regs[a] = t[key.s.toString("utf8")];
        break;
      }
      case 0x4d: {
        // KGC R[A] = kgc[B]
        const k = kgc(b);
        if (k.t === "tab") regs[a] = runtimeFromKgc(k);
        else if (k.t === "s") regs[a] = { s: k.s.toString("utf8") };
        else regs[a] = { prim: scalarValue(k) };
        break;
      }
      case 0x4c: // TNEW R[A] = 新表
        regs[a] = { arr: [], hash: new Map() };
        break;
      case 0x56: {
        // TSETS R[C][kgc[B]] = R[A]
        const key = kgc(b);
        if (key.t !== "s") throw new Error(`TSETS 键非法 @指令${i}`);
        rtSet(regs[c], key.s.toString("utf8"), regs[a]);
        if (isPlaceholder(regs[c])) rootValue = regs[a];
        break;
      }
      case 0x57: // TSETB R[C][B] = R[A]
        rtSet(regs[c], b, regs[a]);
        break;
      case 0x55: {
        // TSETV R[C][R[B]] = R[A]
        const keyReg = regs[b];
        if (!keyReg || keyReg.prim === undefined)
          throw new Error(`TSETV 键寄存器非数值 @指令${i}`);
        rtSet(regs[c], keyReg.prim, regs[a]);
        if (isPlaceholder(regs[c])) {
          rootValue = regs[a];
          rootId = keyReg.prim;
        }
        break;
      }
      case 0x09: // KNUM R[A] = kn[B]
        regs[a] = { prim: kn[b] };
        break;
      case 0x4a: // KPRI R[A] = nil/false/true
        regs[a] = { prim: b === 0 ? null : b === 1 ? false : true };
        break;
      case 0x08: {
        // 数字装载 R[A] = 0.0 + 符号扩展D（编译器 materialize 数值立即数）
        const imm = (d << 16) >> 16; // int16 符号扩展
        regs[a] = { prim: imm + 0 };
        break;
      }
      case 0x2e: {
        // UNM R[A] = -R[D]
        const v = regs[d];
        regs[a] = { prim: -v.prim };
        break;
      }
      case 0x32: // RET
        return { id: rootId, value: rootValue };
      default:
        throw new Error(`未实现的操作码 0x${op.toString(16)} @指令${i}`);
    }
  }
  throw new Error("记录无 RET 收尾");
}

// 解码整文件：{ id -> 表对象 } Map（id 为根赋值整数键）
export function decodeSharecfg(bin) {
  const rd = new Reader(bin);
  const result = new Map();
  for (;;) {
    const size = rd.uleb();
    if (size === 0) break;
    const start = rd.p;
    const sizeuv =
      rd.bin[rd.p] ^ rd.bin[rd.p + 1] ^ rd.bin[rd.p + 2] ^ rd.bin[rd.p + 3];
    rd.p += 4;
    const sizekn = rd.uleb();
    const sizekgc = rd.uleb();
    const sizebc = rd.uleb();
    const bc = rd.bytes(sizebc * 4);
    rd.bytes(sizeuv * 2);
    const kn = [];
    for (let i = 0; i < sizekn; i++) kn.push(readKn(rd));
    const kgcList = [];
    for (let i = 0; i < sizekgc; i++) kgcList.push(readKgc(rd));
    const consumed = rd.p - start;
    if (consumed !== size) {
      throw new Error(`记录 ${result.size} 对账失败 ${consumed}/${size}`);
    }
    const { id, value } = runRecord(bc, kn, kgcList);
    result.set(id, rtToJs(value));
  }
  return result;
}
