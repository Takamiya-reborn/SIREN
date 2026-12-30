// 画质档位层单测（node scripts/tests/unit/test_stage_quality.mjs，在仓库根目录跑）。
// 覆盖 stageQuality.js 纯函数：预设表完整性、非法档位回退、渲染分辨率钳制三重
// （档位上限 / GPU 帧缓冲 / 下限 1）、遮罩缓冲 2 的幂收敛、档位持久化、
// BaseTexture 过滤应用与 Cubism 遮罩缓冲升级（合成 stub，不依赖真模型）。
import { suite } from "../helpers/suite.mjs";

const { check, eq, section, finish } = suite("stage_quality");

const {
  QUALITY_ORDER,
  DEFAULT_QUALITY,
  QUALITY_LABELS,
  QUALITY_STORAGE_KEY,
  normalizeQuality,
  getQualityPreset,
  computeEffectiveResolution,
  resolveClippingMaskSize,
  applyClippingMaskSize,
  applyTextureQuality,
  getQuality,
  setQuality,
} = await import("../../../src/stage/stageQuality.js");

// ============ 预设表 ============
section("预设表完整性");
{
  const EXPECTED = ["standard", "high", "ultra", "extreme"];
  eq("四档 key 齐", QUALITY_ORDER, EXPECTED);
  eq("默认档为高清", DEFAULT_QUALITY, "high");
  for (const q of QUALITY_ORDER) {
    const p = getQualityPreset(q);
    check(
      `${q} 预设字段齐`,
      p.key === q &&
        QUALITY_LABELS[q] !== undefined &&
        p.resolutionScale > 0 &&
        p.maxResolution >= p.resolutionScale &&
        [512, 1024, 2048].includes(p.clippingMaskSize) &&
        [0, 8, 16].includes(p.anisotropicLevel) &&
        typeof p.preferMipmap === "boolean",
    );
  }
  check(
    "遮罩与各向异性随档位单调不降",
    QUALITY_ORDER.every(
      (q, i, a) =>
        i === 0 ||
        (getQualityPreset(q).clippingMaskSize >=
          getQualityPreset(a[i - 1]).clippingMaskSize &&
          getQualityPreset(q).anisotropicLevel >=
            getQualityPreset(a[i - 1]).anisotropicLevel),
    ),
  );
}

// ============ 档位归一 ============
section("非法档位回退默认");
{
  eq("非法字符串回退", normalizeQuality("bogus"), DEFAULT_QUALITY);
  eq("空串回退", normalizeQuality(""), DEFAULT_QUALITY);
  eq("undefined 回退", normalizeQuality(undefined), DEFAULT_QUALITY);
  eq("合法档位原样", normalizeQuality("ultra"), "ultra");
}

// ============ 渲染分辨率 ============
section("渲染分辨率三重钳制");
{
  // (dpr, quality, width, height, maxRb) → 期望倍率
  const cases = [
    // dpr × 档位倍率
    { args: { dpr: 2, quality: "high" }, want: 2 },
    { args: { dpr: 2, quality: "ultra" }, want: 3 },
    { args: { dpr: 2, quality: "extreme" }, want: 4 },
    { args: { dpr: 1, quality: "standard" }, want: 1 },
    // 档位上限
    { args: { dpr: 10, quality: "high" }, want: 4 },
    { args: { dpr: 10, quality: "extreme" }, want: 5 },
    // GPU 帧缓冲钳制（MAX_RENDERBUFFER_SIZE / 视口长边）
    {
      args: { dpr: 2, quality: "ultra", width: 4000, maxRenderbufferSize: 4096 },
      want: 1.02,
    },
    // 两位小数向下取整
    { args: { dpr: 1.333, quality: "ultra" }, want: 1.99 },
    // 下限 1 与 dpr 异常值兜底
    { args: { dpr: 0.4, quality: "standard" }, want: 1 },
    { args: { dpr: 0, quality: "high" }, want: 1 },
  ];
  for (const { args, want } of cases) {
    eq(
      `computeEffectiveResolution(${JSON.stringify(args)})`,
      computeEffectiveResolution(args),
      want,
    );
  }
}

// ============ 移动端分辨率钳制档 ============
section("移动端分辨率钳制档");
{
  // 移动端取预设的 resolutionScaleMobile/maxResolutionMobile（设备内存调优值）；
  // dpr 3 屏：high 恰好 dpr 直通，超采样档按移动上限封顶
  const cases = [
    { args: { dpr: 3, quality: "high", isMobile: true }, want: 3 },
    { args: { dpr: 3, quality: "standard", isMobile: true }, want: 2.5 },
    { args: { dpr: 3, quality: "ultra", isMobile: true }, want: 3.25 },
    { args: { dpr: 3, quality: "extreme", isMobile: true }, want: 3.5 },
    // 低 dpr 屏按 scale 放大（2 × 1.15 = 2.2999…，两位小数向下取整）
    { args: { dpr: 2, quality: "ultra", isMobile: true }, want: 2.29 },
    // 桌面缺省（isMobile 缺省 false）不受移动档影响
    { args: { dpr: 3, quality: "ultra" }, want: 4.5 },
  ];
  for (const { args, want } of cases) {
    eq(
      `mobile computeEffectiveResolution(${JSON.stringify(args)})`,
      computeEffectiveResolution(args),
      want,
    );
  }
  check(
    "移动端上限随档位单调不降",
    QUALITY_ORDER.every(
      (q, i, a) =>
        i === 0 ||
        getQualityPreset(q).maxResolutionMobile >=
          getQualityPreset(a[i - 1]).maxResolutionMobile,
    ),
  );
}

// ============ 遮罩缓冲边长 ============
section("遮罩缓冲 2 的幂收敛");
{
  eq("标准档 512", resolveClippingMaskSize("standard"), 512);
  eq("高清档 1024", resolveClippingMaskSize("high"), 1024);
  eq("超清档 2048", resolveClippingMaskSize("ultra"), 2048);
  eq("极致档 2048", resolveClippingMaskSize("extreme"), 2048);
  eq("MAX_TEXTURE_SIZE 收敛（1000→512）", resolveClippingMaskSize("high", 1000), 512);
  eq("极小 MAX_TEXTURE_SIZE 兜底 256", resolveClippingMaskSize("high", 300), 256);
  eq("非法档位按默认档收敛", resolveClippingMaskSize("bogus"), 1024);
}

// ============ 档位持久化 ============
section("档位持久化往返");
{
  eq("初始读档值（无 localStorage 环境即默认档）", getQuality(), DEFAULT_QUALITY);
  eq("setQuality 落档", setQuality("ultra"), "ultra");
  eq("getQuality 读回", getQuality(), "ultra");
  eq("setQuality 非法值回默认", setQuality("bogus"), DEFAULT_QUALITY);
  eq("回退后读档一致", getQuality(), DEFAULT_QUALITY);
  check("存储键名约定", QUALITY_STORAGE_KEY === "stage.quality");
}

// ============ BaseTexture 过滤 ============
section("BaseTexture 各向异性与 mipmap");
{
  // pixi MIPMAP_MODES 合成（离线/近邻/完整三态）
  const MIPMAP_MODES = { OFF: 0, POW2: 1, ON: 2 };

  // mipmap 对齐真实 BaseTexture 语义：访问器 setter 在值变化时标脏样式（anisotropicLevel 无 setter，靠层内手动标脏）
  const makeBT = () => {
    const bt = { anisotropicLevel: 0, dirtyStyleId: 0, _mipmap: MIPMAP_MODES.POW2 };
    Object.defineProperty(bt, "mipmap", {
      get() {
        return this._mipmap;
      },
      set(v) {
        if (this._mipmap !== v) {
          this._mipmap = v;
          this.dirtyStyleId++;
        }
      },
    });
    return bt;
  };

  {
    const bt = makeBT();
    const changed = applyTextureQuality(bt, "high", { mipmapModes: MIPMAP_MODES });
    check("高清档应用各向异性 8x + 完整 mipmap", bt.anisotropicLevel === 8 && bt.mipmap === MIPMAP_MODES.ON);
    // anisotropicLevel 裸属性手动标脏一次 + mipmap setter 内部标脏一次 = 2
    eq("样式标脏恰两次（各向异性 + mipmap）", bt.dirtyStyleId, 2);
    check("返回有变化", changed === true);
  }
  {
    const bt = makeBT();
    bt.anisotropicLevel = 8;
    bt._mipmap = MIPMAP_MODES.ON;
    applyTextureQuality(bt, "high", { mipmapModes: MIPMAP_MODES });
    eq("已就位则不标脏", bt.dirtyStyleId, 0);
  }
  {
    const bt = makeBT();
    applyTextureQuality(bt, "standard", { mipmapModes: MIPMAP_MODES });
    check("标准档各向异性 0 + POW2 mipmap（贴图 mipmap 非 OFF 才动）", bt.anisotropicLevel === 0 && bt.mipmap === MIPMAP_MODES.POW2);
  }
  {
    const bt = makeBT();
    bt.mipmap = MIPMAP_MODES.OFF;
    applyTextureQuality(bt, "ultra", { mipmapModes: MIPMAP_MODES });
    check("mipmap OFF（直通纹理）不被动", bt.mipmap === MIPMAP_MODES.OFF && bt.anisotropicLevel === 16);
  }
  {
    const bt = makeBT();
    applyTextureQuality(bt, "high");
    check("未传 mipmapModes 时只动各向异性", bt.anisotropicLevel === 8 && bt.mipmap === MIPMAP_MODES.POW2);
  }
  check("空纹理旁路", applyTextureQuality(null, "high") === false);
}

// ============ Cubism 遮罩缓冲升级 ============
section("Cubism 遮罩缓冲升级");
{
  // 无遮罩使用的模型（isUsingMasking false）整段旁路
  const noMask = {
    renderer: {
      getModel: () => ({ isUsingMasking: () => false }),
      setClippingMaskBufferSize: () => {
        throw new Error("不应触发重建");
      },
    },
  };
  check("无遮罩模型旁路", applyClippingMaskSize(noMask, 1024) === false);

  // 有遮罩模型：记录重建与 setGL 补调
  const makeMasked = (currentSize, withGl) => {
    const calls = { resize: 0, setGL: 0 };
    const renderer = {
      getModel: () => ({ isUsingMasking: () => true }),
      getClippingMaskBufferSize: () => currentSize,
      setClippingMaskBufferSize: (s) => {
        calls.resize++;
        currentSize = s;
      },
      ...(withGl ? { gl: {} } : {}),
    };
    renderer._clippingManager = {
      setGL: () => {
        calls.setGL++;
      },
    };
    return { renderer, calls };
  };

  {
    const { renderer, calls } = makeMasked(256, true);
    check("缓冲升级触发重建", applyClippingMaskSize({ renderer }, 1024) === true);
    eq("setClippingMaskBufferSize 恰一次", calls.resize, 1);
    eq("gl 已就位补调 setGL 恰一次", calls.setGL, 1);
  }
  {
    const { renderer, calls } = makeMasked(1024, true);
    check("同尺寸免重建", applyClippingMaskSize({ renderer }, 1024) === true);
    eq("同尺寸不触发重建", calls.resize, 0);
    eq("同尺寸不触发 setGL", calls.setGL, 0);
  }
  {
    const { renderer, calls } = makeMasked(256, false);
    check("gl 未就位不补 setGL", applyClippingMaskSize({ renderer }, 1024) === true && calls.setGL === 0 && calls.resize === 1);
  }
  {
    // renderer 链缺失（未创建渲染器的 internalModel）旁路
    check("renderer 缺失旁路", applyClippingMaskSize({}, 1024) === false);
  }
}

finish();
