// 解锁动画 CPK 抽取探针：originsource/cpk/unlock_<id>.cpk → MPEG-2 裸流 .m2v。
// CPK = CRI 容器（魔数 "CPK "），内容 = CRID 头块 + @SFV 数据块流（Sofdec1/MPEG-2）。
// @SFV 块负载剥 24B 块头 + 尾部 foot 字节后按序拼接 = MPEG-2 ES。头块含序列头（0x1B3）。
// 用法: node scripts/tests/probe/cpk_extract.mjs <cpk路径|皮肤id> [输出.m2v路径]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const arg = process.argv[2];
const out = process.argv[3];
if (!arg) {
  console.error("用法: node scripts/tests/probe/cpk_extract.mjs <cpk路径|皮肤id> [输出.m2v]");
  process.exit(1);
}
const path = existsSync(arg)
  ? arg
  : join(".tmp/bundles", arg.endsWith(".cpk") ? arg : `unlock_${arg}.cpk`);
const buf = readFileSync(path);
if (buf.toString("latin1", 0, 4) !== "CPK ")
  throw new Error(`非 CPK 文件: ${path}`);

// CRID 头块固定在 0x1800（CPK 头 @UTF 表对齐到 0x1800）
let p = 0x1800;
if (buf.toString("latin1", 0x1800, 0x1804) !== "CRID")
  throw new Error("CRID 头块不在 0x1800，CPK 头布局非预期");

// USM 块步进：块 = [type(4)][size u32 BE][hdr u16][foot u16][payload...size]，
// 块间有零填充（对齐填充不定长），步进失配时逐字节找下一个合法块头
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
const skipFill = (q) => {
  for (let i = 1; i < 0x800 && q + i <= buf.length - 12; i++)
    if (isBlock(q + i)) return q + i;
  return null;
};

const chunks = [];
let blocks = 0, videoBlocks = 0, seqHeader = false, seqInfo = null;
while (p < buf.length - 12) {
  if (!isBlock(p)) {
    const next = skipFill(p);
    if (next === null) break;
    p = next;
    continue;
  }
  const type = buf.toString("latin1", p, p + 4);
  const size = buf.readUInt32BE(p + 4);
  const hdr = buf.readUInt16BE(p + 8);
  const foot = buf.readUInt16BE(p + 10);
  blocks++;
  if (type === "@SFV" && size > 12 + hdr + foot) {
    const payload = buf.subarray(p + 8 + hdr, p + size - foot);
    // 数据块 = payload 以 00 00 01 start code 开头的帧（元数据块 = @UTF 表/#HEA/#MET
    // 标记），一帧一块；只拼帧数据，元数据块跳过
    if (
      payload[0] === 0 && payload[1] === 0 && payload[2] === 1
    ) {
      videoBlocks++;
      chunks.push(payload);
      if (
        !seqHeader && payload[3] === 0xb3
      ) {
        seqHeader = true;
        const v = (payload[4] << 4) | (payload[5] >> 4);
        const h = ((payload[5] & 0xf) << 8) | payload[6];
        const fpsCode = payload[7] & 0xf;
        const FPS = [0, 24, 25, 30, 30, 30, 30, 30, 30];
        seqInfo = { w: v, h, fps: FPS[fpsCode] ?? 30 };
      }
    }
  }
  p += size;
}
if (!seqHeader) throw new Error("未找到 MPEG-2 序列头（非 Sofdec1 MPEG-2？）");
const es = Buffer.concat(chunks);
const target = out ?? path.replace(/\.cpk$/i, ".m1v");
writeFileSync(target, es);

// ---- MPEG-TS 封装（JSMpeg.Demuxer.TS 直读）：每帧一个 PES（stream_id 0xE0），
// PTS 90kHz 按帧序推进（fps 帧间隔 = 90000/fps）；每帧独立 PES，解码端按 PTS 逐帧出画 ----
function muxTs(frames, fps) {
  const PID = 0x100;
  let cc = 0;
  const step = Math.round(90000 / fps);
  const packets = [];
  const encPts = (pts) => {
    // 33bit = '0010' + ts[32..30] + m | ts[29..22] | ts[21..15] + m | ts[14..7] | ts[6..0] + m
    const p32_30 = (pts >>> 30) & 0x7;
    const p29_22 = (pts >>> 22) & 0xff;
    const p21_15 = (pts >>> 15) & 0x7f;
    const p14_7 = (pts >>> 7) & 0xff;
    const p6_0 = pts & 0x7f;
    return Buffer.from([
      0x20 | (p32_30 << 1) | 1,
      p29_22,
      ((p21_15 << 1) | 1) & 0xff,
      p14_7,
      ((p6_0 << 1) | 1) & 0xff,
    ]);
  };
  const tsPacket = (pusi, chunk) => {
    const pkt = Buffer.alloc(188);
    pkt[0] = 0x47;
    pkt[1] = (pusi ? 0x40 : 0x00) | ((PID >> 8) & 0x1f);
    pkt[2] = PID & 0xff;
    const cap = 184;
    if (chunk.length < cap) {
      // 填充 = adaptation field（JSMpeg 按 afLen 跳过）；负载起点 = 4+1+afLen
      pkt[3] = 0x30 | (cc & 0x0f);
      pkt[4] = cap - chunk.length - 1;
      pkt[5] = 0x00;
      chunk.copy(pkt, 5 + pkt[4]);
    } else {
      pkt[3] = 0x10 | (cc & 0x0f);
      chunk.copy(pkt, 4);
    }
    cc = (cc + 1) & 0x0f;
    return pkt;
  };
  frames.forEach((frame, i) => {
    // 超过 PES 16 位长度上限（65535）的大帧拆多段 PES（同 PTS，解码器按字节流累积）
    const MAX_PES_PAYLOAD = 65000;
    for (let seg = 0; seg < frame.length; seg += MAX_PES_PAYLOAD) {
      const part = frame.subarray(seg, Math.min(seg + MAX_PES_PAYLOAD, frame.length));
      const pes = Buffer.concat([
        Buffer.from([0, 0, 1, 0xe0]),
        (() => {
          const h = Buffer.alloc(2);
          h.writeUInt16BE(8 + part.length, 0);
          return h;
        })(),
        // PES 头按 JSMpeg.Demuxer.TS 的读法：flags1 + flags2（顶位 = PTS 存在）
        // + header_length(5) + PTS
        Buffer.from([0x80, 0x80, 0x05]),
        encPts(i * step),
        part,
      ]);
      for (let off = 0; off < pes.length; off += 184)
        packets.push(tsPacket(off === 0, pes.subarray(off, off + 184)));
    }
  });
  return Buffer.concat(packets);
}
const tsTarget = target.replace(/\.m1v$/, ".ts");
writeFileSync(tsTarget, muxTs(chunks, seqInfo.fps));

console.log(
  `抽取完成: ${videoBlocks}/${blocks} 视频块 → ${target}（${(es.length / 1024 / 1024).toFixed(2)}MB，${seqInfo.w}x${seqInfo.h}@${seqInfo.fps}）+ ${tsTarget}`,
);
