// spine 4.x .skel 二进制解析与 4.1 JSON 转换：碧蓝航线 9.8 客户端起 Ani 皮肤的骨架格式。
// 语法权威 = 官方 spine-ts 4.3 SkeletonBinary（对 4.3.23 实测骨架逐字段吻合，未见游戏魔改；
// 3.8 时代的 nonessential 占位 int 在 4.3 骨架中不存在）。
// 关键点：
//   - 头部 = int64 hash + 版本串 + AABB + referenceScale + nonessential + strings 表（官方 4.2 起格式）
//   - float/int32 大端（C# BinaryWriter 语义）；varint 无符号 7 位续位编码；zigzag 仅用于事件 int
//   - 字节必须是 bundle 内 TextAsset 的原始字节（typetree 的 m_Script 经 UTF-8 解码已毁二进制段，不可用）
//   - 字符串要么内联（readString：字节数-1），要么 strings 表引用（1 基，0 = null）
//
// parseSkel(bytes) -> 解析树；toSpine41Json(parsed, warn) -> spine 4.1 JSON 文档（@pixi-spine/runtime-4.1 加载）。
// 4.2+ 独有特性按降级策略处理（physics/slider 约束与时间轴、inherit 时间轴、drawOrder 文件夹时间轴、clamp 变换约束），
// 触发即经 warn 上报，不静默丢弃。

const INHERIT_NAMES = [
  "Normal",
  "OnlyTranslation",
  "NoRotationOrReflection",
  "NoScale",
  "NoScaleOrReflection",
];
const BLEND_NAMES = ["normal", "additive", "multiply", "screen"];
const POSITION_MODES = ["Fixed", "Percent"];
const SPACING_MODES = ["Length", "Fixed", "Percent"];
const ROTATE_MODES = ["Tangent", "Chain", "ChainScale"];
const FROM_PROPS = ["rotate", "x", "y", "scaleX", "scaleY", "shearY"];

export function parseSkel(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 每步读取前记位置，抛错时带上偏移与十六进制上下文，定位语法分歧点
  const ctx = () => `@${p}/${bytes.length}: ${toHexCtx(bytes, p)}`;
  const guard =
    (fn) =>
    (...args) => {
      try {
        return fn(...args);
      } catch (e) {
        throw new Error(`spineSkel: 读取出错 ${ctx()}（${e.message}）`);
      }
    };
  let p = 0;
  const strings = [];
  const u8 = guard(() => bytes[p++]);
  const f32 = guard(() => {
    const v = dv.getFloat32(p, false);
    p += 4;
    return v;
  });
  const i32 = guard(() => {
    const v = dv.getInt32(p, false);
    p += 4;
    return v;
  });
  const varint = guard(() => {
    let b = u8();
    let v = b & 0x7f;
    let sh = 0;
    while (b & 0x80) {
      b = u8();
      sh += 7;
      v |= (b & 0x7f) << sh;
    }
    return v;
  });
  const int = () => varint();
  // ReadInt(false)：zigzag 解码（事件 Int 用）
  const intSigned = () => {
    const v = varint();
    return (v >> 1) ^ -(v & 1);
  };
  const bool = () => u8() !== 0;
  const utf8 = new TextDecoder("utf-8");
  function str() {
    const n = varint();
    if (n === 0) return null;
    if (n === 1) return "";
    const s = utf8.decode(bytes.subarray(p, p + n - 1));
    p += n - 1;
    return s;
  }
  const strRef = () => {
    const i = varint();
    return i === 0 ? null : strings[i - 1];
  };
  // 通用单值/双值时间轴帧：0/缺省=线性，1=stepped，2=bezier（每值 4 个控制点）
  const curve1 = () => {
    const t = u8();
    if (t === 1) return "stepped";
    if (t === 2) return [[f32(), f32(), f32(), f32()]];
    return undefined;
  };
  const curveN = (n) => {
    const t = u8();
    if (t === 1) return "stepped";
    if (t === 2) {
      const c = [];
      for (let i = 0; i < n; i++) c.push([f32(), f32(), f32(), f32()]);
      return c;
    }
    return undefined;
  };
  // 加权与否由附件 flag 位决定（4.3 语义，流内无 bool）；
  // 加权时 vertexCount 后还有一个总条目数 n（骨骼计数表总长 = 顶点数 + 骨骼引用数），循环按 n 走
  const readVertices = (weighted) => {
    const vertexCount = int();
    if (!weighted) {
      const v = [];
      for (let i = 0; i < vertexCount * 2; i++) v.push(f32());
      return { vertexCount, vertices: v, bones: null };
    }
    const n = int();
    const bones = [];
    const verts = [];
    for (let b = 0; b < n; ) {
      const bn = int();
      bones.push(bn);
      b++;
      for (let j = 0; j < bn; j++) {
        bones.push(int());
        b++;
        verts.push(f32(), f32(), f32());
      }
    }
    return { vertexCount, vertices: verts, bones };
  };
  const readFloatArray = (n) => {
    const v = [];
    for (let i = 0; i < n; i++) v.push(f32());
    return v;
  };
  // 4.3 起三角形表每项是 varint（3.8 是大端 u16）
  const readShortArray = (n) => {
    const v = [];
    for (let i = 0; i < n; i++) v.push(int());
    return v;
  };

  // ---- 头部与 strings 表 ----
  const lowHash = i32();
  const highHash = i32();
  const version = str();
  const x = f32(),
    y = f32(),
    width = f32(),
    height = f32();
  const referenceScale = f32();
  const nonessential = bool();
  let fps, imagesPath, audioPath;
  if (nonessential) {
    fps = f32();
    imagesPath = str();
    audioPath = str();
  }
  const strCount = int();
  for (let i = 0; i < strCount; i++) {
    const s = str();
    if (s === null)
      throw new Error(`spineSkel: strings 表第 ${i} 项为 null ${ctx()}`);
    strings.push(s);
  }

  // ---- 骨骼 ----
  const boneCount = int();
  const bones = [];
  for (let i = 0; i < boneCount; i++) {
    const name = str();
    const parent = i === 0 ? null : int();
    const rotation = f32(),
      bx = f32(),
      by = f32(),
      scaleX = f32(),
      scaleY = f32(),
      shearX = f32(),
      shearY = f32();
    const inherit = u8();
    const length = f32();
    const skinRequired = bool();
    let color, icon, visible;
    if (nonessential) {
      color = i32();
      icon = str();
      const iconSize = f32();
      const iconRotation = f32();
      visible = bool();
    }
    bones.push({
      name,
      parent,
      rotation,
      x: bx,
      y: by,
      scaleX,
      scaleY,
      shearX,
      shearY,
      inherit: INHERIT_NAMES[inherit] ?? inherit,
      length,
      skinRequired,
      color,
      icon,
      visible,
    });
  }

  // ---- 槽位 ----
  const slotCount = int();
  const slots = [];
  for (let i = 0; i < slotCount; i++) {
    const name = str();
    const bone = int();
    const color = i32();
    const darkColor = i32();
    const attachment = strRef();
    const blendMode = BLEND_NAMES[int()] ?? int();
    if (nonessential) u8(); // visible
    slots.push({ name, bone, color, darkColor, attachment, blendMode });
  }

  // ---- 约束（统一循环，类型字节分派）----
  const constraintCount = int();
  const constraints = [];
  const parseTransformProps = (flags) => {
    // flags>>5 个属性映射：from 属性 -> [to 属性列表（offset/max/scale）]
    const propCount = flags >> 5;
    const properties = [];
    for (let k = 0; k < propCount; k++) {
      const from = u8();
      const fromOffset = f32();
      const toCount = u8();
      const to = [];
      for (let t = 0; t < toCount; t++) {
        const type = u8();
        const offset = f32();
        const max = f32();
        const scale = f32();
        to.push({ type, offset, max, scale });
      }
      properties.push({ from, fromOffset, to });
    }
    return properties;
  };
  for (let i = 0; i < constraintCount; i++) {
    const name = str();
    const type = u8();
    if (type === 0) {
      // IK
      const boneCount2 = int();
      const bones2 = [];
      for (let k = 0; k < boneCount2; k++) bones2.push(int());
      const target = int();
      const flags = u8();
      const scaleYMode = (flags & 2) !== 0 ? u8() : null;
      const mix = (flags & 32) !== 0 && (flags & 64) !== 0 ? f32() : null;
      const softness = (flags & 128) !== 0 ? f32() : null;
      constraints.push({
        type: "ik",
        name,
        bones: bones2,
        target,
        skinRequired: (flags & 1) !== 0,
        bendPositive: (flags & 4) === 0,
        compress: (flags & 8) !== 0,
        stretch: (flags & 16) !== 0,
        scaleYMode,
        mix,
        softness,
      });
    } else if (type === 1) {
      // path
      const boneCount2 = int();
      const bones2 = [];
      for (let k = 0; k < boneCount2; k++) bones2.push(int());
      const targetSlot = int();
      const flags = u8();
      constraints.push({
        type: "path",
        name,
        bones: bones2,
        target: targetSlot,
        skinRequired: (flags & 1) !== 0,
        positionMode: POSITION_MODES[(flags >> 1) & 1],
        spacingMode: SPACING_MODES[(flags >> 2) & 3],
        rotateMode: ROTATE_MODES[(flags >> 4) & 3],
        offsetRotation: (flags & 128) !== 0 ? f32() : 0,
        position: f32(),
        spacing: f32(),
        mixRotate: f32(),
        mixX: f32(),
        mixY: f32(),
      });
    } else if (type === 2) {
      // transform
      const boneCount2 = int();
      const bones2 = [];
      for (let k = 0; k < boneCount2; k++) bones2.push(int());
      const source = int();
      const flags = u8();
      const properties = parseTransformProps(flags);
      const offFlags = u8();
      const offsets = [];
      for (const bit of [1, 2, 4, 8, 16, 32])
        offsets.push((offFlags & bit) !== 0 ? f32() : 0);
      const mixFlags = u8();
      const mixes = [];
      for (const bit of [1, 2, 4, 8, 16, 32])
        mixes.push((mixFlags & bit) !== 0 ? f32() : null);
      constraints.push({
        type: "transform",
        name,
        bones: bones2,
        source,
        skinRequired: (flags & 1) !== 0,
        localSource: (flags & 2) !== 0,
        localTarget: (flags & 4) !== 0,
        additive: (flags & 8) !== 0,
        clamp: (flags & 16) !== 0,
        properties,
        offsets,
        mixes,
      });
    } else if (type === 3) {
      // physics（官方 4.3 语义；实测游戏骨架未使用，保留完整解码供校验）
      const bone = int();
      const flags = u8();
      const c = {
        type: "physics",
        name,
        bone,
        skinRequired: (flags & 1) !== 0,
        x: (flags & 2) !== 0 ? f32() : 0,
        y: (flags & 4) !== 0 ? f32() : 0,
        rotate: (flags & 8) !== 0 ? f32() : 0,
        scaleX: (flags & 16) !== 0 ? f32() : 1,
        shearX: (flags & 32) !== 0 ? f32() : 0,
        limit: (flags & 64) !== 0 ? f32() : 5000,
        step: 1 / u8(),
        inertia: f32(),
        strength: f32(),
        damping: f32(),
        massInverse: (flags & 128) !== 0 ? f32() : 1,
        wind: f32(),
        gravity: f32(),
      };
      const flags2 = u8();
      c.mix = (flags2 & 128) !== 0 ? f32() : 1;
      constraints.push(c);
    } else if (type === 4) {
      // slider（官方 4.3 语义；fromType 越界时读取器直接跳到下一条约束）
      const flags = u8();
      const c = {
        type: "slider",
        name,
        skinRequired: (flags & 1) !== 0,
        loop: (flags & 2) !== 0,
      };
      if ((flags & 8) !== 0) {
        const value = f32();
        if (nonessential && (flags & 64) !== 0) c.max = value;
        else c.time = value;
      }
      if ((flags & 16) !== 0) c.mix = (flags & 32) !== 0 ? f32() : 1;
      if ((flags & 64) !== 0) {
        c.local = (flags & 128) !== 0;
        c.bone = int();
        const offset = f32();
        const fromType = u8();
        if (fromType > 5) {
          constraints.push(c);
          continue;
        }
        c.property = FROM_PROPS[fromType];
        c.offset = offset;
        c.offset2 = f32();
        c.scale = f32();
      }
      constraints.push(c);
    } else {
      throw new Error(`spineSkel: 未知约束类型 ${type}（${name}）${ctx()}`);
    }
  }

  // ---- 附件（默认皮肤 + 命名皮肤）----
  const readAttachment = (slotIndex, placeholder) => {
    const flags = u8();
    const type = flags & 7;
    const name = (flags & 8) !== 0 ? strRef() : placeholder;
    if (type === 0) {
      // region
      const hasPath = (flags & 16) !== 0;
      const path = hasPath ? strRef() : name;
      const color = (flags & 32) !== 0 ? i32() : -1;
      const sequence = (flags & 64) !== 0 ? readSequence() : null;
      const rotation = (flags & 128) !== 0 ? f32() : 0;
      const ax = f32(),
        ay = f32(),
        scaleX = f32(),
        scaleY = f32(),
        aw = f32(),
        ah = f32();
      return {
        type: "region",
        name,
        path,
        color,
        sequence,
        rotation,
        x: ax,
        y: ay,
        scaleX,
        scaleY,
        width: aw,
        height: ah,
      };
    }
    if (type === 1) {
      // bounding box
      const vertices = readVertices((flags & 16) !== 0);
      const color = nonessential ? i32() : 0;
      return { type: "boundingbox", name, vertices, color };
    }
    if (type === 2) {
      // mesh：uvs 为 2N 个 float（每顶点 u,v），三角形数 = (2N - hull - 2)×3（官方口径）
      const hasPath = (flags & 16) !== 0;
      const path = hasPath ? strRef() : name;
      const color = (flags & 32) !== 0 ? i32() : -1;
      const sequence = (flags & 64) !== 0 ? readSequence() : null;
      const hullLength = int();
      const vertices = readVertices((flags & 128) !== 0);
      const uvs = readFloatArray(vertices.vertexCount * 2);
      const triangles = readShortArray(
        (vertices.vertexCount * 2 - hullLength - 2) * 3,
      );
      let timelineSlots = null;
      const slotCount2 = int();
      if (slotCount2 > 0) {
        timelineSlots = [];
        for (let k = 0; k < slotCount2; k++) timelineSlots.push(int());
      }
      let edges = null,
        mw = 0,
        mh = 0;
      if (nonessential) {
        edges = readShortArray(int());
        mw = f32();
        mh = f32();
      }
      return {
        type: "mesh",
        name,
        path,
        color,
        sequence,
        hullLength,
        vertices,
        uvs,
        triangles,
        timelineSlots,
        edges,
        width: mw,
        height: mh,
      };
    }
    if (type === 3) {
      // linked mesh：skinIndex + slotIndex + 占位名定位源网格
      const hasPath = (flags & 16) !== 0;
      const path = hasPath ? strRef() : name;
      const color = (flags & 32) !== 0 ? i32() : -1;
      const sequence = (flags & 64) !== 0 ? readSequence() : null;
      const inheritTimelines = (flags & 128) !== 0;
      const sourceSlotIndex = int();
      const sourceSkinIndex = int();
      const source = strRef();
      let mw = 0,
        mh = 0;
      if (nonessential) {
        mw = f32();
        mh = f32();
      }
      return {
        type: "linkedmesh",
        name,
        path,
        color,
        sequence,
        inheritTimelines,
        sourceSlotIndex,
        sourceSkinIndex,
        source,
        width: mw,
        height: mh,
      };
    }
    if (type === 4) {
      // path
      const vertices = readVertices((flags & 64) !== 0);
      const lengths = readFloatArray(vertices.vertexCount / 3);
      const color = nonessential ? i32() : 0;
      return {
        type: "path",
        name,
        closed: (flags & 16) !== 0,
        constantSpeed: (flags & 32) !== 0,
        vertices,
        lengths,
        color,
      };
    }
    if (type === 5) {
      // point
      const rotation = f32();
      const px = f32(),
        py = f32();
      const color = nonessential ? i32() : 0;
      return { type: "point", name, rotation, x: px, y: py, color };
    }
    if (type === 6) {
      // clipping
      const endSlotIndex = int();
      const vertices = readVertices((flags & 16) !== 0);
      const color = nonessential ? i32() : 0;
      return {
        type: "clipping",
        name,
        endSlotIndex,
        convex: (flags & 32) !== 0,
        inverse: (flags & 64) !== 0,
        vertices,
        color,
      };
    }
    throw new Error(`spineSkel: 未知附件类型 ${type}${ctx()}`);
  };
  const readSequence = () => {
    const count = int();
    const start = int();
    const digits = int();
    const setupIndex = int();
    return { count, start, digits, setupIndex };
  };
  const readSkin = (defaultSkin) => {
    let slotCount2;
    const skin = {
      name: "default",
      bones: [],
      constraints: [],
      attachments: {},
    };
    if (defaultSkin) {
      slotCount2 = int();
      if (slotCount2 === 0) return null;
    } else {
      skin.name = str();
      if (nonessential) skin.color = i32();
      const nb = int();
      for (let k = 0; k < nb; k++) skin.bones.push(int());
      const nc = int();
      for (let k = 0; k < nc; k++) skin.constraints.push(int());
      slotCount2 = int();
    }
    for (let s = 0; s < slotCount2; s++) {
      const slotIndex = int();
      const nn = int();
      const entry = { slotIndex, attachments: [] };
      for (let k = 0; k < nn; k++) {
        const placeholder = strRef();
        const q = p;
        try {
          entry.attachments.push({
            placeholder,
            attachment: readAttachment(slotIndex, placeholder),
          });
        } catch (e) {
          // 带上槽位与占位名，定位最后一个成功附件
          throw new Error(
            `spineSkel: 附件解析失败（槽位 ${slotIndex} 占位 ${placeholder}）: ${e.message}`,
          );
        }
      }
      skin.attachments[slotIndex] = entry;
    }
    return skin;
  };
  const defaultSkin = readSkin(true);
  const skins = [];
  const namedSkinCount = int();
  for (let i = 0; i < namedSkinCount; i++) skins.push(readSkin(false));

  // ---- 事件定义 ----
  const events = [];
  const eventCount = int();
  for (let i = 0; i < eventCount; i++) {
    const name = str();
    const e = {
      name,
      int: intSigned(),
      float: f32(),
      string: str(),
      audioPath: str(),
    };
    if (e.audioPath) {
      e.volume = f32();
      e.balance = f32();
    }
    events.push(e);
  }

  // ---- 动画 ----
  // 单帧颜色分量（u8/255）
  const colorFrame = (n) => {
    const vals = [];
    for (let k = 0; k < n; k++) vals.push(u8() / 255);
    return vals;
  };
  // 首帧读 time+值；帧间读 time2+值+曲线（time2 向后携带，不重复读）
  const readTimelineFrames = (frameCount, valueCount) => {
    const frames = [];
    let time = f32();
    let values = [];
    for (let k = 0; k < valueCount; k++) values.push(f32());
    for (let frame = 0; frame < frameCount; frame++) {
      const f = { time, values };
      frames.push(f);
      if (frame === frameCount - 1) break;
      time = f32();
      values = [];
      for (let k = 0; k < valueCount; k++) values.push(f32());
      f.next = { time, values, curve: curveN(valueCount) };
    }
    return frames;
  };
  const animations = [];
  const animationCount = int();
  for (let ai = 0; ai < animationCount; ai++) {
    const name = str();
    const slotTimelines = [];
    const boneTimelines = [];
    const ikTimelines = [];
    const transformTimelines = [];
    const pathTimelines = [];
    const physicsTimelines = [];
    const sliderTimelines = [];
    const attachmentTimelines = [];
    const drawOrder = [];
    const drawOrderFolders = [];
    const eventFrames = [];
    int(); // 时间轴总数（冗余计数，逐段各读）

    // 槽位时间轴
    for (let i = 0, n = int(); i < n; i++) {
      const slotIndex = int();
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const type = u8();
        const frameCount = int();
        if (type === 0) {
          // attachment
          const frames = [];
          for (let f = 0; f < frameCount; f++)
            frames.push({ time: f32(), name: strRef() });
          slotTimelines.push({ slotIndex, type: "attachment", frames });
        } else if (
          type === 1 ||
          type === 2 ||
          type === 3 ||
          type === 4 ||
          type === 5
        ) {
          // rgba(4)/rgb(3)/rgba2(7)/rgb2(6)/alpha(1)
          const comp = { 1: 4, 2: 3, 3: 7, 4: 6, 5: 1 }[type];
          const kind = {
            1: "rgba",
            2: "rgb",
            3: "rgba2",
            4: "rgb2",
            5: "alpha",
          }[type];
          const bezierCount = int();
          const frames = [];
          let time = f32();
          let vals = colorFrame(comp);
          for (let f = 0; ; f++) {
            frames.push({ time, values: vals });
            if (f === frameCount - 1) break;
            time = f32();
            vals = colorFrame(comp);
            const curve = curveN(comp);
            frames[frames.length - 1].next = {
              time,
              values: vals,
              curve,
            };
          }
          slotTimelines.push({ slotIndex, type: kind, bezierCount, frames });
        } else {
          throw new Error(`spineSkel: 未知槽位时间轴类型 ${type}${ctx()}`);
        }
      }
    }

    // 骨骼时间轴
    for (let i = 0, n = int(); i < n; i++) {
      const boneIndex = int();
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const type = u8();
        const frameCount = int();
        if (type === 10) {
          // inherit：4.2+ 独有，4.1 无法表达，转换时降级
          const frames = [];
          for (let f = 0; f < frameCount; f++)
            frames.push({ time: f32(), inherit: u8() });
          boneTimelines.push({ boneIndex, type: "inherit", frames });
          continue;
        }
        const kind = [
          "rotate",
          "translate",
          "translatex",
          "translatey",
          "scale",
          "scalex",
          "scaley",
          "shear",
          "shearx",
          "sheary",
        ][type];
        if (!kind)
          throw new Error(`spineSkel: 未知骨骼时间轴类型 ${type}${ctx()}`);
        const valueCount = kind === "rotate" ? 1 : 2;
        const bezierCount = int();
        const boneTimeline = {
          boneIndex,
          type: kind,
          bezierCount,
          frames: readTimelineFrames(frameCount, valueCount),
        };
        boneTimelines.push(boneTimeline);
      }
    }

    // IK 约束时间轴：每帧 flags 位标记 mix/softness 有值与曲线
    for (let i = 0, n = int(); i < n; i++) {
      const index = int();
      const frameCount = int();
      const bezierCount = int();
      const frames = [];
      let flags = u8();
      let time = f32();
      let mix = (flags & 1) !== 0 ? ((flags & 2) !== 0 ? f32() : 1) : 0;
      let softness = (flags & 4) !== 0 ? f32() : 0;
      for (let f = 0; ; f++) {
        const frameData = {
          time,
          mix,
          softness,
          bendPositive: (flags & 8) !== 0,
          compress: (flags & 16) !== 0,
          stretch: (flags & 32) !== 0,
        };
        if (f === frameCount - 1) {
          frames.push(frameData);
          break;
        }
        frames.push(frameData);
        flags = u8();
        const time2 = f32();
        const mix2 = (flags & 1) !== 0 ? ((flags & 2) !== 0 ? f32() : 1) : 0;
        const softness2 = (flags & 4) !== 0 ? f32() : 0;
        let curve = undefined;
        if ((flags & 64) !== 0) curve = "stepped";
        else if ((flags & 128) !== 0)
          curve = [
            [f32(), f32(), f32(), f32()],
            [f32(), f32(), f32(), f32()],
          ];
        frames[frames.length - 1].next = { time: time2, curve };
        time = time2;
        mix = mix2;
        softness = softness2;
      }
      ikTimelines.push({ index, bezierCount, frames });
    }

    // transform 约束时间轴：固定 6 值（mixRotate/mixX/mixY/mixScaleX/mixScaleY/mixShearY）
    for (let i = 0, n = int(); i < n; i++) {
      const index = int();
      const frameCount = int();
      const bezierCount = int();
      const frames = [];
      let cur = [f32(), f32(), f32(), f32(), f32(), f32()];
      let time = f32();
      for (let f = 0; ; f++) {
        frames.push({ time, values: cur });
        if (f === frameCount - 1) break;
        const time2 = f32();
        const cur2 = [f32(), f32(), f32(), f32(), f32(), f32()];
        frames[frames.length - 1].next = {
          time: time2,
          values: cur2,
          curve: curveN(6),
        };
        time = time2;
        cur = cur2;
      }
      transformTimelines.push({ index, bezierCount, frames });
    }

    // path 约束时间轴
    for (let i = 0, n = int(); i < n; i++) {
      const index = int();
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const type = u8();
        const frameCount = int();
        const bezierCount = int();
        const kind = { 0: "position", 1: "spacing", 2: "mix" }[type];
        if (!kind)
          throw new Error(`spineSkel: 未知 path 时间轴类型 ${type}${ctx()}`);
        const valueCount = kind === "mix" ? 3 : 1;
        pathTimelines.push({
          index,
          type: kind,
          bezierCount,
          frames: readTimelineFrames(frameCount, valueCount),
        });
      }
    }

    // physics 约束时间轴（实测骨架未用）
    for (let i = 0, n = int(); i < n; i++) {
      const index = int() - 1;
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const type = u8();
        const frameCount = int();
        if (type === 8) {
          const frames = [];
          for (let f = 0; f < frameCount; f++) frames.push({ time: f32() });
          physicsTimelines.push({ index, type: "reset", frames });
          continue;
        }
        const kind = {
          0: "inertia",
          1: "strength",
          2: "damping",
          4: "mass",
          5: "wind",
          6: "gravity",
          7: "mix",
        }[type];
        if (!kind)
          throw new Error(`spineSkel: 未知 physics 时间轴类型 ${type}${ctx()}`);
        const bezierCount = int();
        physicsTimelines.push({
          index,
          type: kind,
          bezierCount,
          frames: readTimelineFrames(frameCount, 1),
        });
      }
    }

    // slider 时间轴（实测骨架未用）
    for (let i = 0, n = int(); i < n; i++) {
      const index = int();
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const type = u8();
        const frameCount = int();
        const bezierCount = int();
        const kind = { 0: "time", 1: "mix" }[type];
        if (!kind)
          throw new Error(`spineSkel: 未知 slider 时间轴类型 ${type}${ctx()}`);
        sliderTimelines.push({
          index,
          type: kind,
          bezierCount,
          frames: readTimelineFrames(frameCount, 1),
        });
      }
    }

    // 附件时间轴（deform / sequence）
    for (let i = 0, n = int(); i < n; i++) {
      const skinIndex = int();
      for (let ii = 0, nn = int(); ii < nn; ii++) {
        const slotIndex = int();
        for (let iii = 0, nnn = int(); iii < nnn; iii++) {
          const attachmentName = strRef();
          const type = u8();
          const frameCount = int();
          if (type === 0) {
            // deform：帧内 [spanEnd, spanStart, 值...]；end=0 表示整顶点集
            const bezierCount = int();
            const frames = [];
            let time = f32();
            for (let f = 0; ; f++) {
              const end = int();
              let deform;
              if (end === 0) deform = { full: true };
              else {
                const start = int();
                const values = [];
                for (let v = start; v < end + start; v++) values.push(f32());
                deform = { start, values };
              }
              frames.push({ time, deform });
              if (f === frameCount - 1) break;
              const time2 = f32();
              frames[frames.length - 1].next = { time: time2, curve: curve1() };
              time = time2;
            }
            attachmentTimelines.push({
              skinIndex,
              slotIndex,
              attachmentName,
              type: "deform",
              bezierCount,
              frames,
            });
          } else if (type === 1) {
            // sequence
            const frames = [];
            for (let f = 0; f < frameCount; f++) {
              const modeAndIndex = i32();
              frames.push({
                time: f32(),
                mode: modeAndIndex & 0xf,
                index: modeAndIndex >> 4,
                delay: f32(),
              });
            }
            attachmentTimelines.push({
              skinIndex,
              slotIndex,
              attachmentName,
              type: "sequence",
              frames,
            });
          } else {
            throw new Error(`spineSkel: 未知附件时间轴类型 ${type}${ctx()}`);
          }
        }
      }
    }

    // 绘制顺序时间轴：帧内变更对（原始槽位序号, 偏移）
    const drawOrderCount = int();
    for (let i = 0; i < drawOrderCount; i++) {
      const time = f32();
      const changes = [];
      const changeCount = int();
      let originalIndex = 0;
      for (let k = 0; k < changeCount; k++) {
        const slotIndex = int();
        while (originalIndex !== slotIndex) originalIndex++;
        const offset = int();
        changes.push([slotIndex, offset]);
        originalIndex++;
      }
      drawOrder.push({ time, changes });
    }

    // 绘制顺序文件夹时间轴（4.3 独有，4.1 无法表达，转换时降级）
    const folderCount = int();
    for (let i = 0; i < folderCount; i++) {
      const slotCount3 = int();
      const slots3 = [];
      for (let k = 0; k < slotCount3; k++) slots3.push(int());
      const keyCount = int();
      const keys = [];
      for (let k = 0; k < keyCount; k++) {
        const time = f32();
        const changes = [];
        const changeCount = int();
        let originalIndex = 0;
        for (let c = 0; c < changeCount; c++) {
          const slotIndex = int();
          while (originalIndex !== slotIndex) originalIndex++;
          const offset = int();
          changes.push([slotIndex, offset]);
          originalIndex++;
        }
        keys.push({ time, changes });
      }
      drawOrderFolders.push({ slots: slots3, keys });
    }

    // 事件时间轴
    const eventFrameCount = int();
    for (let i = 0; i < eventFrameCount; i++) {
      const time = f32();
      const eventIndex = int();
      const frame = {
        time,
        eventIndex,
        int: intSigned(),
        float: f32(),
        string: str(),
      };
      const e = events[frame.eventIndex];
      if (e && e.audioPath) {
        frame.volume = f32();
        frame.balance = f32();
      }
      eventFrames.push(frame);
    }

    if (nonessential) {
      i32(); // animation color
    }
    animations.push({
      name,
      slotTimelines,
      boneTimelines,
      ikTimelines,
      transformTimelines,
      pathTimelines,
      physicsTimelines,
      sliderTimelines,
      attachmentTimelines,
      drawOrder,
      drawOrderFolders,
      events: eventFrames,
    });
  }

  if (p !== bytes.length) {
    throw new Error(
      `spineSkel: 解析残留 ${bytes.length - p} 字节 ${ctx()}——语法分歧或魔改未覆盖`,
    );
  }

  return {
    hash: (highHash >>> 0).toString(16) + (lowHash >>> 0).toString(16),
    version,
    x,
    y,
    width,
    height,
    referenceScale,
    nonessential,
    fps,
    imagesPath,
    audioPath,
    strings,
    bones,
    slots,
    constraints,
    defaultSkin,
    skins,
    events,
    animations,
  };
}

function toHexCtx(bytes, p) {
  const win = bytes.subarray(Math.max(0, p - 4), Math.min(bytes.length, p + 8));
  return Array.from(win, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

// ---- 4.1 JSON 转换 ----

// 颜色 int(RGBA 各 8 位) -> "rrggbbaa"（时间轴用无 # 口径；前缀为 false 时输出 #，槽位/附件用）
function rgbaHex(v, hasAlpha = true, prefix = false) {
  const r = (v >>> 24) & 0xff;
  const g = (v >>> 16) & 0xff;
  const b = (v >>> 8) & 0xff;
  const a = v & 0xff;
  const hex = (n) => n.toString(16).padStart(2, "0");
  let s = hex(r) + hex(g) + hex(b);
  if (hasAlpha) s += hex(a);
  return (prefix ? "#" : "") + s;
}

// 帧曲线 -> JSON curve 字段：stepped 字符串 / 按值拼接的平铺控制点数组 / 线性省略
function jsonCurve(frame) {
  const cur = frame.next?.curve ?? frame.curve;
  if (cur === undefined) return undefined;
  if (cur === "stepped") return "stepped";
  const flat = [];
  for (const seg of cur) flat.push(seg[0], seg[1], seg[2], seg[3]);
  return flat;
}

// 单/双值时间轴帧 -> JSON 帧数组（值名按时间轴类型给：angle/x+y 等）
function jsonFrames(frames, valueNames) {
  const out = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const obj = { time: round6(f.time) };
    if (valueNames.length === 1) obj[valueNames[0]] = round6(f.values[0]);
    else
      valueNames.forEach((k, i2) => (obj[k] = round6(f.values[i2])));
    const curve = jsonCurve(f);
    if (curve !== undefined) obj.curve = curve;
    out.push(obj);
  }
  return out;
}

// 加权顶点 -> 官方 spine JSON 4 元组（[count, boneIdx, x, y, weight, ...]）；二进制权重是每骨 3 float
function weightedJson(bones, verts) {
  const out = [];
  let vi = 0;
  for (let i = 0; i < bones.length; ) {
    const bn = bones[i];
    out.push(bn);
    i++;
    for (let k = 0; k < bn; k++) {
      out.push(bones[i++]);
      out.push(round6(verts[vi++]));
      out.push(round6(verts[vi++]));
      out.push(round6(verts[vi++]));
    }
  }
  return out;
}

function round6(v) {
  return Math.round(v * 1e6) / 1e6;
}

export function toSpine41Json(model, warn = () => {}) {
  const slotNames = model.slots.map((s) => s.name);
  const boneNames = model.bones.map((b) => b.name);
  const root = {};

  root.skeleton = {
    hash: model.hash,
    spine: "4.1.23",
    x: round6(model.x),
    y: round6(model.y),
    width: round6(model.width),
    height: round6(model.height),
  };
  if (model.nonessential && model.fps) root.skeleton.fps = model.fps;
  if (model.nonessential && model.imagesPath)
    root.skeleton.images = model.imagesPath;

  root.bones = model.bones.map((b, i) => {
    const o = { name: b.name };
    if (b.parent !== null) o.parent = boneNames[b.parent];
    if (b.rotation) o.rotation = round6(b.rotation);
    if (b.x) o.x = round6(b.x);
    if (b.y) o.y = round6(b.y);
    if (b.scaleX !== 1) o.scaleX = round6(b.scaleX);
    if (b.scaleY !== 1) o.scaleY = round6(b.scaleY);
    if (b.shearX) o.shearX = round6(b.shearX);
    if (b.shearY) o.shearY = round6(b.shearY);
    if (b.length) o.length = round6(b.length);
    if (b.inherit !== "Normal") o.transform = b.inherit;
    if (b.skinRequired) o.skin = true;
    if (b.color !== undefined) o.color = rgbaHex(b.color);
    return o;
  });

  root.slots = model.slots.map((s) => {
    const o = { name: s.name, bone: boneNames[s.bone] };
    if (s.color !== -1 && s.color !== undefined) o.color = rgbaHex(s.color);
    if (s.darkColor !== -1) o.dark = rgbaHex(s.darkColor, false);
    if (s.attachment) o.attachment = s.attachment;
    if (s.blendMode !== "normal") o.blend = s.blendMode;
    return o;
  });

  const ikConstraints = [];
  const transformConstraints = [];
  const pathConstraints = [];
  model.constraints.forEach((c, i) => {
    if (c.type === "ik") {
      const o = {
        name: c.name,
        order: i,
        bones: c.bones.map((bi) => boneNames[bi]),
        target: boneNames[c.target],
      };
      if (c.skinRequired) o.skin = true;
      if (!c.bendPositive) o.bendPositive = false;
      if (c.compress) o.compress = true;
      if (c.stretch) o.stretch = true;
      o.mix = c.mix ?? 1;
      if (c.softness) o.softness = round6(c.softness);
      ikConstraints.push(o);
    } else if (c.type === "path") {
      const o = {
        name: c.name,
        order: i,
        bones: c.bones.map((bi) => boneNames[bi]),
        target: slotNames[c.target],
        positionMode: c.positionMode,
        spacingMode: c.spacingMode,
        rotateMode: c.rotateMode,
      };
      if (c.skinRequired) o.skin = true;
      if (c.offsetRotation) o.rotation = round6(c.offsetRotation);
      if (c.position) o.position = round6(c.position);
      if (c.spacing) o.spacing = round6(c.spacing);
      o.mixRotate = round6(c.mixRotate);
      o.mixX = round6(c.mixX);
      o.mixY = round6(c.mixY);
      pathConstraints.push(o);
    } else if (c.type === "transform") {
      const o = {
        name: c.name,
        order: i,
        bones: c.bones.map((bi) => boneNames[bi]),
        target: boneNames[c.source],
      };
      if (c.skinRequired) o.skin = true;
      // 4.3 属性映射 -> 4.1 offsets/mixes：仅支持每个 from 属性线性映射到同名 to 属性的标准形；
      // max 只在 clamp 开启时生效，clamp 关闭时忽略
      const isStandard =
        !c.clamp &&
        c.properties.every(
          (p) =>
            p.to.length === 1 &&
            p.to[0].type === p.from &&
            p.to[0].offset === 0 &&
            p.to[0].scale === 1 &&
            p.fromOffset === 0,
        );
      if (!isStandard)
        warn(`${c.name}: 变换约束含非标准属性映射/钳制，降级为标准形`);
      const MIX_KEYS = [
        "mixRotate",
        "mixX",
        "mixY",
        "mixScaleX",
        "mixScaleY",
        "mixShearY",
      ];
      const OFF_KEYS = ["rotation", "x", "y", "scaleX", "scaleY", "shearY"];
      if (c.localSource && c.localTarget) o.local = true;
      if (c.additive) o.relative = true;
      if (c.clamp) warn(`${c.name}: clamp 在 4.1 无对应语义，忽略`);
      c.offsets.forEach((v, k) => {
        if (v) o[OFF_KEYS[k]] = round6(v);
      });
      // 4.3 mix 旗标未置位 = mix 0（该属性不生效），且只有 properties 名单内的属性参与；
      // 4.1 JSON 的 mix 缺省值是 1（完全生效），故未生效项必须显式写 0——yunlong_2 实测
      // 照缺省落 1 会让只做位置跟随的约束（yj）强行旋转跟随，眼镜等附件被拧到错误位置
      const propIdx = new Set(c.properties.map((p) => p.from));
      c.mixes.forEach((v, k) => {
        o[MIX_KEYS[k]] = propIdx.has(k) && v !== null ? round6(v) : 0;
      });
      transformConstraints.push(o);
    } else {
      warn(`约束 ${c.name}（${c.type}）为 4.2+ 特性，4.1 无对应物，已丢弃`);
    }
  });
  if (ikConstraints.length) root.ik = ikConstraints;
  if (transformConstraints.length) root.transform = transformConstraints;
  if (pathConstraints.length) root.path = pathConstraints;

  // skins：附件表按槽位名 -> 占位名 -> 附件 JSON
  const attachmentJson = (a, placeholder) => {
    const o = {};
    if (a.name !== placeholder) o.name = a.name;
    if (a.type === "region") {
      o.type = "region";
      if (a.path !== a.name) o.path = a.path;
      if (a.color !== -1) o.color = rgbaHex(a.color);
      if (a.rotation) o.rotation = round6(a.rotation);
      o.x = round6(a.x);
      o.y = round6(a.y);
      o.scaleX = round6(a.scaleX);
      o.scaleY = round6(a.scaleY);
      o.width = round6(a.width);
      o.height = round6(a.height);
      if (a.sequence) o.sequence = seqJson(a);
      return o;
    }
    if (a.type === "mesh") {
      o.type = "mesh";
      if (a.path !== a.name) o.path = a.path;
      if (a.color !== -1) o.color = rgbaHex(a.color);
      o.uvs = a.uvs.map(round6);
      o.triangles = a.triangles;
      o.hull = a.hullLength;
      o.vertexCount = a.vertices.vertexCount;
      if (a.vertices.bones) {
        o.bones = a.vertices.bones;
        o.vertices = weightedJson(a.vertices.bones, a.vertices.vertices);
      } else {
        o.vertices = a.vertices.vertices.map(round6);
      }
      if (a.edges) o.edges = a.edges;
      if (a.width) o.width = round6(a.width);
      if (a.height) o.height = round6(a.height);
      if (a.sequence) o.sequence = seqJson(a);
      return o;
    }
    if (a.type === "linkedmesh") {
      o.type = "linkedmesh";
      if (a.path !== a.name) o.path = a.path;
      if (a.color !== -1) o.color = rgbaHex(a.color);
      o.parent = a.source;
      const srcSkin =
        a.sourceSkinIndex === 0 && model.defaultSkin
          ? "default"
          : model.skins[a.sourceSkinIndex - 1]?.name;
      if (a.sourceSkinIndex > 0 && srcSkin) o.skin = srcSkin;
      // timelines 键 = 是否继承源网格的变形时间轴（默认 true，省略）
      if (!a.inheritTimelines) o.timelines = false;
      if (a.width) o.width = round6(a.width);
      if (a.height) o.height = round6(a.height);
      if (a.sequence) o.sequence = seqJson(a);
      return o;
    }
    if (a.type === "path") {
      o.type = "path";
      if (a.closed) o.closed = true;
      if (a.constantSpeed) o.constantSpeed = true;
      o.vertexCount = a.vertices.vertexCount;
      o.vertices = a.vertices.vertices.map(round6);
      if (a.vertices.bones) {
        o.bones = a.vertices.bones;
        o.vertices = weightedJson(a.vertices.bones, a.vertices.vertices);
      }
      o.lengths = a.lengths.map(round6);
      if (a.color) o.color = rgbaHex(a.color);
      return o;
    }
    if (a.type === "point") {
      o.type = "point";
      o.rotation = round6(a.rotation);
      o.x = round6(a.x);
      o.y = round6(a.y);
      if (a.color) o.color = rgbaHex(a.color);
      return o;
    }
    if (a.type === "clipping") {
      o.type = "clipping";
      o.end = slotNames[a.endSlotIndex];
      o.vertexCount = a.vertices.vertexCount;
      o.vertices = a.vertices.vertices.map(round6);
      if (a.vertices.bones) {
        o.bones = a.vertices.bones;
        o.vertices = weightedJson(a.vertices.bones, a.vertices.vertices);
      }
      if (a.convex) o.convex = true;
      if (a.color) o.color = rgbaHex(a.color);
      return o;
    }
    if (a.type === "boundingbox") {
      o.type = "boundingbox";
      o.vertexCount = a.vertices.vertexCount;
      o.vertices = a.vertices.vertices.map(round6);
      if (a.vertices.bones) {
        o.bones = a.vertices.bones;
        o.vertices = weightedJson(a.vertices.bones, a.vertices.vertices);
      }
      if (a.color) o.color = rgbaHex(a.color);
      return o;
    }
    warn(`未知附件类型 ${a.type}（${a.name}）`);
    return null;
  };
  const seqJson = (a) => ({
    count: a.sequence.count,
    start: a.sequence.start,
    digits: a.sequence.digits,
    setup: a.sequence.setupIndex,
  });

  const skinJson = (skin, isDefault) => {
    const o = { name: skin.name };
    const boneNamesList = skin.bones.map((bi) => boneNames[bi]);
    if (boneNamesList.length) o.bones = boneNamesList;
    const cNames = { ik: [], transform: [], path: [] };
    skin.constraints.forEach((ci) => {
      const c = model.constraints[ci];
      if (c && cNames[c.type]) cNames[c.type].push(c.name);
    });
    if (cNames.ik.length) o.ik = cNames.ik;
    if (cNames.transform.length) o.transform = cNames.transform;
    if (cNames.path.length) o.path = cNames.path;
    const attachments = {};
    for (const slotIndex of Object.keys(skin.attachments)) {
      const entry = skin.attachments[slotIndex];
      const slotName = slotNames[entry.slotIndex];
      const perSlot = {};
      for (const { placeholder, attachment } of entry.attachments) {
        const j = attachmentJson(attachment, placeholder);
        if (j) perSlot[placeholder] = j;
      }
      attachments[slotName] = perSlot;
    }
    o.attachments = attachments;
    return o;
  };
  const skinsJson = [];
  if (model.defaultSkin) skinsJson.push(skinJson(model.defaultSkin, true));
  for (const s of model.skins) skinsJson.push(skinJson(s, false));
  root.skins = skinsJson;

  if (model.events.length) {
    // 官方 4.1 JSON：events 是事件名为键的对象（无 name 字段）
    root.events = {};
    for (const e of model.events) {
      const o = {};
      if (e.int) o.int = e.int;
      if (e.float) o.float = e.float;
      if (e.string) o.string = e.string;
      if (e.audioPath) {
        o.audio = e.audioPath;
        o.volume = e.volume ?? 1;
        o.balance = e.balance ?? 0;
      }
      root.events[e.name] = o;
    }
  }

  // animations
  const animsOut = {};
  const VALUE_NAMES = {
    rotate: ["value"],
    translate: ["x", "y"],
    translatex: ["value"],
    translatey: ["value"],
    scale: ["x", "y"],
    scalex: ["value"],
    scaley: ["value"],
    shear: ["x", "y"],
    shearx: ["value"],
    sheary: ["value"],
    position: ["value"],
    spacing: ["value"],
    mix: ["mixRotate", "mixX", "mixY"],
  };
  for (const anim of model.animations) {
    const o = {};
    // 骨骼时间轴按骨名分组
    const bones = {};
    for (const t of anim.boneTimelines) {
      if (t.type === "inherit") {
        warn(
          `${anim.name}: inherit 时间轴在 4.1 无对应物，丢弃（骨骼 ${boneNames[t.boneIndex]}）`,
        );
        continue;
      }
      const boneName = boneNames[t.boneIndex];
      (bones[boneName] ??= {})[t.type] = jsonFrames(
        t.frames,
        VALUE_NAMES[t.type],
      );
    }
    if (Object.keys(bones).length) o.bones = bones;
    // 槽位时间轴按槽名分组：颜色分量走官方 4.1 的十六进制串口径（light/dark 键）
    const slots2 = {};
    const hexOf = (vals) =>
      vals
        .map((v) =>
          Math.round(v * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    for (const t of anim.slotTimelines) {
      const slotName = slotNames[t.slotIndex];
      const group = (slots2[slotName] ??= {});
      if (t.type === "attachment") {
        group.attachment = t.frames.map((f) => ({
          time: round6(f.time),
          name: f.name ?? null,
        }));
      } else {
        const out = [];
        for (const f of t.frames) {
          const obj = { time: round6(f.time) };
          const v = f.values;
          if (t.type === "rgba") obj.color = hexOf(v);
          else if (t.type === "rgb") obj.color = hexOf(v);
          else if (t.type === "alpha") obj.value = round6(v[0]);
          else if (t.type === "rgba2") {
            obj.light = hexOf(v.slice(0, 4));
            obj.dark = hexOf(v.slice(4));
          } else {
            obj.light = hexOf(v.slice(0, 3));
            obj.dark = hexOf(v.slice(3));
          }
          const curve = f.next?.curve;
          if (curve !== undefined)
            obj.curve =
              curve === "stepped" ? "stepped" : curve.flatMap((s) => s);
          out.push(obj);
        }
        group[t.type] = out;
      }
    }
    if (Object.keys(slots2).length) o.slots = slots2;
    // 约束时间轴
    const ik = {};
    for (const t of anim.ikTimelines) {
      const cname = model.constraints[t.index]?.name ?? `ik${t.index}`;
      ik[cname] = t.frames.map((f, i) => {
        const obj = {
          time: round6(f.time),
          mix: round6(f.mix ?? 0),
          softness: round6(f.softness ?? 0),
        };
        if (!f.bendPositive) obj.bendPositive = false;
        if (f.compress) obj.compress = true;
        if (f.stretch) obj.stretch = true;
        const curve = f.next?.curve;
        if (curve !== undefined)
          obj.curve = curve === "stepped" ? "stepped" : curve.flatMap((s) => s);
        return obj;
      });
    }
    if (Object.keys(ik).length) o.ik = ik;
    const transform2 = {};
    for (const t of anim.transformTimelines) {
      const cname = model.constraints[t.index]?.name ?? `transform${t.index}`;
      const MIX_KEYS = [
        "mixRotate",
        "mixX",
        "mixY",
        "mixScaleX",
        "mixScaleY",
        "mixShearY",
      ];
      // 4.3 只应用约束 properties 名单内的属性，未映射属性的流值是死数据；4.1 会应用
      // 时间轴写的全部 mix——未映射属性必须钉在 setup 值（0），否则动画期会强行生效
      const c = model.constraints[t.index];
      const propIdx = new Set(c?.properties?.map((p) => p.from) ?? [0, 1, 2, 3, 4, 5]);
      transform2[cname] = t.frames.map((f) => {
        const obj = { time: round6(f.time) };
        MIX_KEYS.forEach((k, i2) =>
          (obj[k] = propIdx.has(i2) ? round6(f.values[i2]) : 0),
        );
        const curve = f.next?.curve;
        if (curve !== undefined)
          obj.curve = curve === "stepped" ? "stepped" : curve.flatMap((s) => s);
        return obj;
      });
    }
    if (Object.keys(transform2).length) o.transform = transform2;
    const path2 = {};
    for (const t of anim.pathTimelines) {
      const cname = model.constraints[t.index]?.name ?? `path${t.index}`;
      (path2[cname] ??= {})[t.type] = jsonFrames(t.frames, VALUE_NAMES[t.type]);
    }
    if (Object.keys(path2).length) o.path = path2;
    if (anim.physicsTimelines.length || anim.sliderTimelines.length) {
      warn(
        `${anim.name}: physics/slider 时间轴为 4.2+ 特性，4.1 无对应物，丢弃`,
      );
    }
    // 附件时间轴（deform/sequence）按皮肤名 -> 槽名 -> 附件名分组
    const attachments = {};
    for (const t of anim.attachmentTimelines) {
      const skinName =
        t.skinIndex === 0 && model.defaultSkin
          ? "default"
          : model.skins[t.skinIndex - 1]?.name;
      if (!skinName) continue;
      const slotName = slotNames[t.slotIndex];
      const per = ((attachments[skinName] ??= {})[slotName] ??= {});
      const tgt = (per[t.attachmentName] ??= {});
      if (t.type === "deform") {
        // 官方 4.1 JSON：vertices 只存跨度值，start>0 时以 offset 键给出
        const out = [];
        for (const f of t.frames) {
          const obj = { time: round6(f.time) };
          if (!f.deform.full) {
            obj.vertices = f.deform.values.map(round6);
            if (f.deform.start) obj.offset = f.deform.start;
          }
          const curve = f.next?.curve;
          if (curve !== undefined)
            obj.curve =
              curve === "stepped" ? "stepped" : curve.flatMap((s) => s);
          out.push(obj);
        }
        tgt.deform = out;
      } else {
        // SequenceMode 枚举名：hold/once/loop/pingpong
        const MODE_NAMES = ["hold", "once", "loop", "pingpong"];
        tgt.sequence = t.frames.map((f) => ({
          time: round6(f.time),
          index: f.index,
          mode: MODE_NAMES[f.mode] ?? "hold",
          delay: round6(f.delay ?? 0),
        }));
      }
    }
    if (Object.keys(attachments).length) o.attachments = attachments;
    if (anim.drawOrderFolders.length) {
      warn(
        `${anim.name}: drawOrder 文件夹时间轴为 4.3 独有，4.1 无法表达，丢弃（${anim.drawOrderFolders.length} 段）`,
      );
    }
    if (anim.drawOrder.length) {
      o.drawOrder = anim.drawOrder.map((f) => {
        const offsets = f.changes.map(([slotIndex, offset]) => ({
          slot: slotNames[slotIndex],
          offset,
        }));
        return { time: round6(f.time), offsets };
      });
    }
    if (anim.events.length) {
      o.events = anim.events.map((f) => {
        const e = model.events[f.eventIndex] ?? {};
        const obj = {
          name: e.name ?? `event${f.eventIndex}`,
          time: round6(f.time),
        };
        if (f.int) obj.int = f.int;
        if (f.float) obj.float = round6(f.float);
        if (f.string) obj.string = f.string;
        if (e.audioPath) {
          if (f.volume) obj.volume = f.volume;
          if (f.balance) obj.balance = f.balance;
        }
        return obj;
      });
    }
    animsOut[anim.name] = o;
  }
  root.animations = animsOut;
  return root;
}

function findAttachment(model, skinIndex, slotIndex, attachmentName) {
  const skin =
    skinIndex === 0 && model.defaultSkin
      ? model.defaultSkin
      : model.skins[skinIndex - 1];
  const entry = skin?.attachments[slotIndex];
  return entry?.attachments.find((a) => a.placeholder === attachmentName)
    ?.attachment;
}

// ---- 特性盘点（探针用）----
export function describeSkel(model) {
  const cons = {};
  for (const c of model.constraints) cons[c.type] = (cons[c.type] ?? 0) + 1;
  const timelineTypes = {};
  const count = (arr, extra) => {
    for (const t of arr)
      timelineTypes[t.type] = (timelineTypes[t.type] ?? 0) + 1;
  };
  for (const a of model.animations) {
    count(a.slotTimelines);
    count(a.boneTimelines);
    count(a.ikTimelines, true);
    count(a.transformTimelines, true);
    count(a.pathTimelines);
    count(a.physicsTimelines);
    count(a.sliderTimelines);
    for (const t of a.attachmentTimelines)
      timelineTypes[t.type] = (timelineTypes[t.type] ?? 0) + 1;
    if (a.drawOrder.length)
      timelineTypes["drawOrder"] = (timelineTypes["drawOrder"] ?? 0) + 1;
    if (a.drawOrderFolders.length)
      timelineTypes["drawOrderFolders"] =
        (timelineTypes["drawOrderFolders"] ?? 0) + 1;
    if (a.events.length)
      timelineTypes["events"] = (timelineTypes["events"] ?? 0) + 1;
  }
  const attTypes = {};
  const scanSkin = (skin) => {
    for (const k of Object.keys(skin.attachments)) {
      for (const { attachment } of skin.attachments[k].attachments) {
        attTypes[attachment.type] = (attTypes[attachment.type] ?? 0) + 1;
        if (attachment.sequence)
          attTypes["sequence"] = (attTypes["sequence"] ?? 0) + 1;
      }
    }
  };
  if (model.defaultSkin) scanSkin(model.defaultSkin);
  for (const s of model.skins) scanSkin(s);
  return {
    version: model.version,
    bones: model.bones.length,
    slots: model.slots.length,
    constraints: cons,
    skins: [
      model.defaultSkin ? "default" : null,
      ...model.skins.map((s) => s.name),
    ].filter(Boolean),
    events: model.events.map((e) => e.name),
    animations: model.animations.map((a) => a.name),
    attachmentTypes: attTypes,
    timelineTypes,
    nonessential: model.nonessential,
    referenceScale: model.referenceScale,
  };
}
