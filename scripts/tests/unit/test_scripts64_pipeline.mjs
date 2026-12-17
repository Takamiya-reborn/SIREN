// scripts64 解包链单元测试：Scipio.www 解密回环、UnityFS 解包、luabuilds 资产
// 提取、luachunk 解码（含 >255 常量索引回归）与 luaText 渲染往返。
import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import {
  decryptScripts64,
  unwrapUnityFS,
  extractLuabuilds,
} from "../../lua/scripts64.js";
import { decodeLuachunk, decodeLuachunkModule } from "../../lua/luachunk.js";
import { renderSharecfgTable } from "../../lua/luaText.js";
import { readTableById } from "../../lua/lua.js";

const U = (x) => x >>> 0;
const KEYS = [
  0x1d774bbc, 0x0096c0e8, 0x0069a28c, 0x35dacbb9, 0x0063cec2, 0x005a6ba5,
  0x1492712e, 0x0092de19, 0x000b6293, 0x03df5646, 0x005063c2, 0x007293d5,
  0x005e5ba3, 0x30c3afcb, 0x011ca676, 0x00784ead, 0x004bb902, 0x0049f48c,
  0x05813954,
];
const DELTA = 0xf90042fb >>> 0;
const SUM0 = 0x0dff7a0a >>> 0;
const C20 = 0x06ffbd05 >>> 0;

function mixRound(x, k, s) {
  const a = U((k ^ x) + (x ^ s));
  const g = U(U(U(x << 4) ^ (x >>> 3)) + U(U(x >>> 5) ^ U(x << 2)));
  return U(a ^ g);
}

// 解密的代数逆（4 路轮换同序反推）：由明文块构出密文块。
// 路A 轮次（解密序）：v1 -= F(v0, k[1^w], s)；v0 -= F(v1, k[w], s)；s += DELTA（两轮）
function encryptBlock(p0, p1, mode, blockIdx) {
  if (mode === 2) {
    // 路D：异或自逆
    return [U(p0 ^ blockIdx ^ KEYS[13]), U(p1 ^ blockIdx ^ KEYS[2])];
  }
  if (mode === 0) {
    // 反推：末轮的减法链逐层加回（P.v1 先于 P.v0 落定）
    const s1 = SUM0,
      s2 = U(SUM0 + DELTA);
    const w1 = (s1 >>> 2) & 3,
      w2 = (s2 >>> 2) & 3;
    const v0r1 = U(p0 + mixRound(p1, KEYS[w2], s2));
    const v1r1 = U(p1 + mixRound(v0r1, KEYS[1 ^ w2], s2));
    const c0 = U(v0r1 + mixRound(v1r1, KEYS[w1], s1));
    const c1 = U(v1r1 + mixRound(c0, KEYS[1 ^ w1], s1));
    return [c0, c1];
  }
  if (mode === 1) {
    // 路B：标准 XTEA 半轮逐层加回
    const s1 = SUM0,
      s2 = U(SUM0 + DELTA);
    const v0r1 = U(
      p0 + U(U(KEYS[0] + U(p1 << 4)) ^ U(p1 + s2) ^ U(KEYS[1] + (p1 >>> 5))),
    );
    const v1r1 = U(
      p1 +
        U(U(KEYS[2] + U(v0r1 << 4)) ^ U(v0r1 + s2) ^ U(KEYS[3] + (v0r1 >>> 5))),
    );
    const c0 = U(
      v0r1 +
        U(U(KEYS[0] + U(v1r1 << 4)) ^ U(v1r1 + s1) ^ U(KEYS[1] + (v1r1 >>> 5))),
    );
    const c1 = U(
      v1r1 + U(U(KEYS[2] + U(c0 << 4)) ^ U(c0 + s1) ^ U(KEYS[3] + (c0 >>> 5))),
    );
    return [c0, c1];
  }
  // 路C：v1 键 = k[(s>>>11)&3]，v0 键 = k[c2&3]，c2 独立步进；逐层加回
  const s1 = SUM0,
    s2 = U(SUM0 + DELTA);
  const c21 = C20,
    c22 = U(C20 + DELTA);
  const v0r1 = U(
    p0 + U(U(c22 + KEYS[c22 & 3]) ^ U(U(U(p1 << 4) ^ (p1 >>> 5)) + p1)),
  );
  const v1r1 = U(
    p1 +
      U(
        U(s2 + KEYS[(s2 >>> 11) & 3]) ^
          U(U(U(v0r1 << 4) ^ (v0r1 >>> 5)) + v0r1),
      ),
  );
  const c0 = U(
    v0r1 + U(U(c21 + KEYS[c21 & 3]) ^ U(U(U(v1r1 << 4) ^ (v1r1 >>> 5)) + v1r1)),
  );
  const c1 = U(
    v1r1 +
      U(U(s1 + KEYS[(s1 >>> 11) & 3]) ^ U(U(U(c0 << 4) ^ (c0 >>> 5)) + c0)),
  );
  return [c0, c1];
}

function encryptScripts64(plain) {
  // 约定：plain 末 4 字节是 key=0 的槽位，载荷 = plain[0..len-4)
  const bodyLen = plain.length - 4;
  const out = Buffer.alloc(plain.length);
  let i = 0;
  let mode = 0;
  do {
    const p0 = plain.readUInt32LE(i);
    const p1 = plain.readUInt32LE(i + 4);
    const [c0, c1] = encryptBlock(p0, p1, mode, i);
    out.writeUInt32LE(c0, i);
    out.writeUInt32LE(c1, i + 4);
    i += 8;
    mode = (mode + 1) & 3;
  } while (i < bodyLen - 8);
  plain.copy(out, i, i, bodyLen); // 残余明文直通
  out.writeUInt32LE(0, plain.length - 4); // 尾长 key = 0
  return out;
}

test("scripts64 解密回环（四路轮换 + 末块直通）", () => {
  const plain = Buffer.alloc(128);
  plain.write("UnityFS", 0, "latin1");
  for (let i = 8; i < 124; i++) plain[i] = (i * 7 + 13) & 0xff;
  plain.writeUInt32LE(0, 124); // 尾长 key = 0（不入载荷）
  const encrypted = encryptScripts64(plain);
  const decrypted = decryptScripts64(encrypted);
  assert.equal(decrypted.length, 124);
  assert.ok(
    decrypted.equals(plain.subarray(0, 124)),
    "解密产物应逐字节还原载荷",
  );
  assert.equal(decrypted.subarray(0, 7).toString("latin1"), "UnityFS");
});

function u32be(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
}
function u16be(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v);
  return b;
}

test("UnityFS 解包（LZ4 blocksinfo + 数据块重组）", () => {
  const data = Buffer.from("hello-luabuilds-serialized-data");
  const bi = Buffer.concat([
    Buffer.alloc(16), // uncompressedDataHash
    u32be(1), // blockCount
    u32be(data.length),
    u32be(data.length),
    u16be(0), // 明文块
    u32be(0), // nodeCount
  ]);
  // LZ4 全字面量块：len >= 15 时 token 低半 = 15 + 扩展字节链
  const lit = bi.length;
  const token = lit >= 15 ? 0xf0 : lit << 4;
  const ext = lit >= 15 ? [lit - 15] : [];
  const biComp = Buffer.concat([Buffer.from([token, ...ext]), bi]);
  const head = Buffer.alloc(64);
  head.write("UnityFS\0", 0, "latin1");
  head.writeUInt32BE(8, 8);
  head.write("5.x.x\0", 12, "latin1");
  head.write("2022.3.62f3\0", 18, "latin1");
  // 头本体到 30：size u64 @30、comp @38、uncomp @42、flags @46，blocksinfo 对齐到 64
  head.writeBigUInt64BE(BigInt(64 + biComp.length + data.length), 30);
  head.writeUInt32BE(biComp.length, 38);
  head.writeUInt32BE(bi.length, 42);
  head.writeUInt32BE(0x243, 46);
  // blocksinfo 落在 64（头本体的 16 对齐）；数据块再 16 对齐（hasPadding）
  const biEnd = 64 + biComp.length;
  const dataStart = Math.ceil(biEnd / 16) * 16;
  const bundle = Buffer.concat([
    head,
    biComp,
    Buffer.alloc(dataStart - biEnd),
    data,
  ]);
  const out = unwrapUnityFS(bundle);
  assert.ok(out.equals(data), "解包数据应与原始序列化数据一致");
});

test("luabuilds 资产提取（名长校验 + 正文魔数不误命中）", () => {
  const fakeMagic = Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x99]);
  const dump1 = Buffer.concat([
    Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x0a]),
    Buffer.from([1, 2, 3]),
  ]);
  // 条目 2 的脚本正文里埋一处假魔数（长度边界应正好截住）
  const dump2Body = Buffer.from([9, 8, 7]);
  const dump2 = Buffer.concat([
    Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x0a]),
    dump2Body,
    fakeMagic,
  ]);
  const name1 = Buffer.from("ship_l2d.lua");
  const name2 = Buffer.from("name_code.lua");
  const u32 = (v) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v);
    return b;
  };
  // [名长][名][nul][补齐至4][脚长][脚本]；条目 1 名 12+nul=13 补 3 字节，条目 2 已对齐
  const blob = Buffer.concat([
    u32(name1.length),
    name1,
    Buffer.from([0, 0, 0]),
    u32(dump1.length),
    dump1,
    fakeMagic, // 无名长背书的游离魔数（须被跳过）
    u32(name2.length),
    name2,
    Buffer.from([0]),
    u32(dump2.length),
    dump2,
  ]);
  const assets = extractLuabuilds(blob);
  assert.equal(assets.size, 2);
  assert.ok(assets.get("ship_l2d.lua").equals(dump1), "条目 1 完整提取");
  assert.ok(
    assets.get("name_code.lua").equals(dump2),
    "条目 2 覆盖到脚长边界（正文假魔数不外溢）",
  );
});

test("luachunk 解码 >255 常量索引（高位字节参与 kgc 定址）", () => {
  // kgc 文件序：[0]=目标表，[1..299]=占位短串，[300]="pg"。
  // 反向索引 kgc[~D]：目标表 D=300（>255，高位字节参与），"pg" D=0。
  const nDummy = 299;
  // kgc 字符串 payload 为自逆变换编码：enc[i] = ~(plain[i] ^ i)
  const encStr = (s) =>
    Buffer.from([...Buffer.from(s)].map((c, i) => ~(c ^ i) & 0xff));
  const keyStr = Buffer.concat([Buffer.from([5 + 6]), encStr("enable")]);
  const tab = Buffer.concat([
    Buffer.from([1, 1, 0]), // tag=1, nhash=1, narray=0
    keyStr,
    Buffer.from([2]), // true
  ]);
  const dummy = Buffer.from([5 + 1, 0x61]); // 短串 "a"
  const pgStr = Buffer.concat([Buffer.from([5 + 2]), encStr("pg")]);
  const kgcItems = [tab];
  for (let i = 0; i < nDummy; i++) kgcItems.push(dummy);
  kgcItems.push(pgStr);
  // 指令（c 为裸 b3 值，写入时再 ^= 指令序号）：
  //   GETTAB R0 = ENV[kgc[0]]；KNUM R1 = kn[0]；KGC R2 = kgc[300]；TSETV R0[R1] = R2；RET
  const instrs = [
    [0x4e, 0x00, 0x00, 0x00],
    [0x09, 0x01, 0x00, 0x00],
    [0x4d, 0x02, 300 & 0xff, 300 >> 8],
    [0x55, 0x02, 0x01, 0x00],
    [0x32, 0x00, 0x00, 0x00],
  ];
  const bc = Buffer.alloc(instrs.length * 4);
  instrs.forEach(([op, a, b, c], idx) => {
    bc[idx * 4] = op;
    bc[idx * 4 + 1] = ~a & 0xff;
    bc[idx * 4 + 2] = b;
    bc[idx * 4 + 3] = c ^ idx;
  });
  const uleb = (v) => {
    const out = [];
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return Buffer.from(out);
  };
  const kn = [7];
  const body = Buffer.concat([
    Buffer.from([6, 6, 8, 8]), // flags=6/numparams=0/framesize=8/sizeuv=0（h3=异或链收口）
    uleb(kn.length),
    uleb(kgcItems.length),
    uleb(instrs.length),
    bc,
    Buffer.from([kn[0] << 1]), // kn 项编码：(v<<1)|has64
    ...kgcItems,
  ]);
  const record = Buffer.concat([uleb(body.length), body, Buffer.from([0])]);
  const result = decodeLuachunk(
    Buffer.concat([Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x0a]), record]),
  );
  // 根赋值：占位键 7 = { enable: true }（高索引表经 TSETV 落位）
  const root = result.get(7);
  assert.ok(root, "高索引 kgc 表应经根赋值落位");
  assert.equal(root.enable, true);
});

// 模块形态脚本合成用例的公共装配：记录体 + 带头记录流
const encStr = (s) =>
  Buffer.from([...Buffer.from(s)].map((c, i) => ~(c ^ i) & 0xff));
const strItem = (s) =>
  Buffer.concat([Buffer.from([5 + s.length]), encStr(s)]);
function buildChunk(instrs, kgcItems, kn = []) {
  const bc = Buffer.alloc(instrs.length * 4);
  instrs.forEach(([op, a, b, c], idx) => {
    bc[idx * 4] = op;
    bc[idx * 4 + 1] = ~a & 0xff;
    bc[idx * 4 + 2] = b;
    bc[idx * 4 + 3] = c ^ idx;
  });
  const uleb = (v) => {
    const out = [];
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return Buffer.from(out);
  };
  const knBytes = kn.map((v) => Buffer.from([v << 1]));
  const body = Buffer.concat([
    Buffer.from([6, 6, 8, 8]), // flags=6/numparams=0/framesize=8/sizeuv=0（h3=异或链收口）
    uleb(kn.length),
    uleb(kgcItems.length),
    uleb(instrs.length),
    bc,
    ...knBytes,
    ...kgcItems,
  ]);
  const record = Buffer.concat([uleb(body.length), body, Buffer.from([0])]);
  return Buffer.concat([Buffer.from([0x1b, 0x4c, 0x4a, 0x02, 0x0a]), record]);
}

test("luachunk 模块形态解码（class 装配 + KPRI 变体 + RET 捕获返回表）", () => {
  // kgc 反向索引：文件序末位 = kgc[0]。指令流复刻 SpinePaintingConst.lua 形态：
  //   GETTAB class → CALL → 字段落表（数字/KPRI 变体 false/嵌套表）→ RET 返回模块表
  const kgcItems = ["action", "ship_drag_datas", "drag", "flag", "drag_type_normal", "class"].map(strItem);
  const instrs = [
    [0x4e, 0, 0, 0], // GETTAB R0 = _ENV['class']
    [0x25, 0, 2, 2], // CALL 垫片：R0 = 新表（class 装配）
    [0x08, 1, 1, 0], // LOADI R1 = 1
    [0x56, 1, 1, 0], // TSETS R0['drag_type_normal'] = R1
    [0x0a, 1, 1, 0], // KPRI 变体 R1 = false
    [0x56, 1, 2, 0], // TSETS R0['flag'] = R1
    [0x4c, 1, 0, 0], // TNEW R1 = 内层表
    [0x4c, 2, 0, 0], // TNEW R2 = 条目表
    [0x06, 3, 3, 0], // KSTR R3 = 'drag'
    [0x56, 3, 5, 2], // TSETS R2['action'] = R3（宿主 R2 运行期表）
    [0x57, 2, 1, 1], // TSETB R1[1] = R2
    [0x56, 1, 4, 0], // TSETS R0['ship_drag_datas'] = R1
    [0x33, 0, 0, 0], // RET 变体：返回 R0
  ];
  const chunk = buildChunk(instrs, kgcItems);
  const mod = decodeLuachunkModule(chunk);
  assert.ok(mod, "模块返回表应被捕获");
  assert.equal(mod.drag_type_normal, 1);
  assert.equal(mod.flag, false);
  assert.deepEqual(mod.ship_drag_datas, [{ action: "drag" }]);
  // 模块形态无 _ENV 根赋值，根赋值通道为空
  assert.equal(decodeLuachunk(chunk).size, 0);
});

test("luachunk 非 class 调用的记录跳过（CALL 垫片只放行 class 装配序）", () => {
  // GETTAB 拿到的是占位值（'require' 无标记）→ CALL 抛错 → 整记录跳过
  const kgcItems = ["require"].map(strItem);
  const instrs = [
    [0x4e, 0, 0, 0], // GETTAB R0 = _ENV['require']（占位）
    [0x25, 0, 1, 1], // CALL 非 class → 抛错
    [0x33, 0, 0, 0],
  ];
  const chunk = buildChunk(instrs, kgcItems);
  assert.equal(decodeLuachunkModule(chunk), null);
});

test("luaText 渲染往返（bracket/dot 两形态经 readTableById 回读）", () => {
  const entries = new Map([
    [
      101,
      {
        name: '引号"与"反斜杠\\',
        range: [-2, 3],
        enable: true,
        ratio: 0.5,
        nested: { time: 0.5, list: [1, 2] },
        empty: {},
      },
    ],
    [102, { name: "plain", id: 102 }],
  ]);
  const text = renderSharecfgTable("pg.base.ship_l2d", entries, "bracket");
  assert.match(text, /^\tpg\.base\.ship_l2d\[101\] = \{/m);
  const fields101 = readTableById(
    text,
    /^\tpg\.base\.ship_l2d\[(\d+)\] = \{$/gm,
    101,
  );
  assert.equal(fields101.name, '引号"与"反斜杠\\');
  assert.deepEqual(fields101.range, [-2, 3]);
  assert.equal(fields101.enable, true);
  assert.equal(fields101.ratio, 0.5);
  assert.equal(fields101.nested.time, 0.5);
  assert.deepEqual(fields101.nested.list, [1, 2]);
  assert.deepEqual(fields101.empty, {});
  assert.equal(fields101.id, undefined);
  const fields102 = readTableById(
    text,
    /^\tpg\.base\.ship_l2d\[(\d+)\] = \{$/gm,
    102,
  );
  assert.equal(fields102.name, "plain");
  // dot 形态（character_voice/表达式键控）
  const dot = new Map([["login", { voice_name: "获取", main_6: "" }]]);
  const dotText = renderSharecfgTable("pg.base.character_voice", dot, "dot");
  assert.match(dotText, /^\tpg\.base\.character_voice\.login = \{/m);
  assert.match(dotText, /voice_name = "获取",/);
});
