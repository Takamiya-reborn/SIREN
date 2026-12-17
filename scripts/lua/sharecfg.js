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
//   0x0a KPRI 变体（B 编码同 0x4a；view 脚本记录实证，与 0x4a 并存于同一 op 表）
//   0x25 CALL     仅放行 class("名") 装配序（GETTAB class 标记值），其余调用形态记录跳过
//   0x33 RET 变体  记录结束并捕获返回值（模块形态脚本的顶层 proto 经此交出返回表）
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
  constructor(bin, p = 0) {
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

// _ENV：_G.pg.base.<表名> 链按需下探；class 挂标记值供 CALL 垫片识别模块装配序
function makeEnv() {
  const env = placeholder(["_ENV"]);
  env._G = env;
  env.pg = placeholder(["pg"]);
  env.pg.base = placeholder(["pg", "base"]);
  env.class = { fn: "class" };
  return env;
}

// 模拟执行单条记录 -> { roots, ret }（roots = 全部根赋值：写入 _ENV 占位链的值，
// key 为 TSETS 的字符串键或 TSETV 的数值键；sharecfgdata 每记录恰 1 个，
// luabuilds 文件级记录可含多个，如 pg.base.<表名> = {...} 整块构造。
// ret = 0x33 RET 变体捕获的返回值，模块形态脚本（class 装配，字段挂返回表而非根赋值）
// 经此交出模块表；数据构造记录恒无返回值，ret = null）
function runRecord(bc, kn, kgcList, framesize = 16) {
  const nkgc = kgcList.length;
  const kgc = (b) => kgcList[nkgc - 1 - b];
  const env = makeEnv();
  // 寄存器容量取 framesize（luabuilds 大记录远超 sharecfgdata 的 16 槽）
  const regs = new Array(framesize + 16).fill(null);
  const roots = [];
  let ret = null;

  for (let i = 0; i < bc.length / 4; i++) {
    const op = bc[i * 4];
    const a = ~bc[i * 4 + 1] & 0xff;
    const b = bc[i * 4 + 2];
    const c = (bc[i * 4 + 3] ^ i) & 0xff;
    const d = b | (c << 8);
    switch (op) {
      case 0x4e: {
        // GETTAB R[A] = _ENV[kgc[~D]]（D 为完整 16 位常量索引，handler 无 0xff 掩码）
        const key = kgc(d);
        if (key.t !== "s") throw new Error(`GETTAB 键非法 @指令${i}`);
        regs[a] = env[key.s.toString("utf8")];
        break;
      }
      case 0x51: {
        // GETFIELD R[A] = R[C][kgc[B]]：占位宿主走占位链下探，运行期表宿主读哈希段
        //（view 脚本的 slot0.<常量> 引用：先存入 class 表再回读）
        const key = kgc(b);
        if (key.t !== "s") throw new Error(`GETFIELD 键非法 @指令${i}`);
        const t = regs[c];
        if (isPlaceholder(t)) regs[a] = t[key.s.toString("utf8")];
        else if (t && t.hash) regs[a] = t.hash.get(key.s.toString("utf8")) ?? null;
        else throw new Error(`GETFIELD 宿主非表 @指令${i}`);
        break;
      }
      case 0x4d:
      case 0x06: {
        // KGC R[A] = kgc[~D]（D 为完整 16 位常量索引，handler 无 0xff 掩码；
        // 大于 255 项的常量表高位字节参与索引，sharecfgdata 小记录恒 0 掩盖了这点）
        // 表取可变副本，字符串取引用；0x06 = 字符串直取变体（handler 直挂
        // LJ_TSTR tag，无拷贝 helper），语义与 0x4d 等价（luachunk 数据记录实证）
        const k = kgc(d);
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
        if (isPlaceholder(regs[c]))
          roots.push({ key: key.s.toString("utf8"), value: regs[a] });
        break;
      }
      case 0x57: // TSETB R[C][B] = R[A]
        rtSet(regs[c], b, regs[a]);
        if (isPlaceholder(regs[c])) roots.push({ key: b, value: regs[a] });
        break;
      case 0x55: {
        // TSETV R[C][R[B]] = R[A]（键取寄存器：整数走数组段，字符串走哈希段；
        // handler 先做 int tag 判定走数组路径，否则落哈希路径）
        const keyReg = regs[b];
        if (!keyReg || (keyReg.prim === undefined && keyReg.s === undefined))
          throw new Error(`TSETV 键寄存器非基元 @指令${i}`);
        const key = keyReg.s !== undefined ? keyReg.s : keyReg.prim;
        rtSet(regs[c], key, regs[a]);
        if (isPlaceholder(regs[c])) roots.push({ key, value: regs[a] });
        break;
      }
      case 0x09: // KNUM R[A] = kn[B]
        regs[a] = { prim: kn[b] };
        break;
      case 0x4a: // KPRI R[A] = nil/false/true
      case 0x0a: // KPRI 变体（B 编码同 0x4a）
        regs[a] = { prim: b === 0 ? null : b === 1 ? false : true };
        break;
      case 0x25: {
        // CALL 垫片：只放行 class("名") 模块装配序（结果 = 新表落回原寄存器），
        // 其余调用形态（真函数依赖）无法静态还原，抛错走记录级跳过
        const callee = regs[a];
        if (!callee || callee.fn !== "class")
          throw new Error(`CALL 非 class 装配序 @指令${i}`);
        regs[a] = { arr: [], hash: new Map() };
        break;
      }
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
        return { roots, ret };
      case 0x33: // RET 变体：捕获返回值后收记录（模块顶层 proto 由此交出返回表）
        ret = regs[a];
        return { roots, ret };
      default:
        throw new Error(`未实现的操作码 0x${op.toString(16)} @指令${i}`);
    }
  }
  throw new Error("记录无 RET 收尾");
}

// 数据构造已实证的操作码全集 + view 脚本模块装配最小集（0x0a/0x25/0x33）；
// 含未知操作码的记录整体跳过（size 自对账可越过，闭包字段不进产物），
// 运行期依赖非 class 调用的记录在 runRecord 抛错走记录级跳过
const KNOWN_OPS = new Set([
  0x4e, 0x51, 0x4d, 0x4c, 0x56, 0x57, 0x55, 0x09, 0x32, 0x4a, 0x08, 0x2e, 0x06,
  0x0a, 0x25, 0x33,
]);

// 解码记录流（start 为流内起始偏移）：{ tables, moduleRet }。
// tables：根赋值键 -> 表对象 Map，键 = 根赋值键（sharecfgdata 为条目 id；
// luabuilds 文件级记录为表名字符串）。moduleRet：首个带返回值的记录（流首 =
// 顶层 proto）经 0x33 交出的模块表，无模块形态返回 null。
function decodeRecordsFull(bin, start) {
  const rd = new Reader(bin, start);
  const result = new Map();
  let moduleRet = null;
  for (;;) {
    const size = rd.uleb();
    if (size === 0) break;
    const start = rd.p;
    // 记录头 4 字节前缀异或链：flags / numparams / framesize / sizeuv
    const h0 = rd.bin[rd.p];
    const h1 = rd.bin[rd.p + 1];
    const h2 = rd.bin[rd.p + 2];
    const sizeuv = h0 ^ h1 ^ h2 ^ rd.bin[rd.p + 3];
    const framesize = h0 ^ h1 ^ h2;
    rd.p += 4;
    const sizekn = rd.uleb();
    const sizekgc = rd.uleb();
    const sizebc = rd.uleb();
    const bc = rd.bytes(sizebc * 4);
    rd.bytes(sizeuv * 2);
    // 先扫操作码：出现未知 op 即按 size 整体跳过该记录
    let runnable = true;
    for (let i = 0; i < sizebc; i++) {
      if (!KNOWN_OPS.has(bc[i * 4])) {
        runnable = false;
        break;
      }
    }
    if (!runnable) {
      rd.p = start + size;
      continue;
    }
    const kn = [];
    for (let i = 0; i < sizekn; i++) kn.push(readKn(rd));
    const kgcList = [];
    let childProto = false;
    for (let i = 0; i < sizekgc; i++) {
      kgcList.push(readKgc(rd));
      if (kgcList[kgcList.length - 1].t === "child") childProto = true;
    }
    if (childProto) {
      // child proto 记录体在 kgc 内展开，跳过该记录
      rd.p = start + size;
      continue;
    }
    const consumed = rd.p - start;
    if (consumed !== size) {
      throw new Error(`记录 ${result.size} 对账失败 ${consumed}/${size}`);
    }
    let roots;
    let ret;
    try {
      ({ roots, ret } = runRecord(bc, kn, kgcList, framesize));
    } catch (e) {
      // 运行期失败 = 该记录为代码形态（依赖未实现的通用语义），
      // 按大小自对账跳过，只丢该记录的根赋值
      e.message = `记录 ${result.size} 跳过: ${e.message}`;
      console.warn(e.message);
      continue;
    }
    for (const root of roots) result.set(root.key, rtToJs(root.value));
    if (moduleRet === null && ret && ret.hash) moduleRet = ret;
  }
  return { tables: result, moduleRet: moduleRet ? rtToJs(moduleRet) : null };
}

// 解码记录流，只取根赋值表：{ 键 -> 表对象 } Map
export function decodeRecords(bin, start = 0) {
  return decodeRecordsFull(bin, start).tables;
}

// 解码记录流，只取模块返回表（class 装配形态的 view 常量脚本，如
// spinepaintingconst）；无返回值返回 null
export function decodeModuleRet(bin, start = 0) {
  return decodeRecordsFull(bin, start).moduleRet;
}

// 解码整文件（无头 sharecfgdata 记录流）：{ id -> 表对象 } Map（id 为根赋值整数键）
export function decodeSharecfg(bin) {
  return decodeRecords(bin, 0);
}
