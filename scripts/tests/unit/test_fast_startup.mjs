// 启动提速辅助逻辑单测（精简立绘依赖过滤与依赖缓存双校验）。
import { suite } from "../helpers/suite.mjs";
import {
  depCacheMatches,
  filterPaintingDeps,
} from "../../../src/mobile/manifest.js";

const { eq, section, finish } = suite("启动提速与依赖缓存");

section("filterPaintingDeps 仅保留 painting/ 键段");
{
  const raw = new Map([
    ["painting/aersasi_4", ["painting/aersasi_4_tex", "painting/aersasi_4_rw_tex"]],
    ["live2d/aersasi_4", ["shader/foo"]],
    ["audio/bgm_1", []],
    ["painting/dengken_2", ["painting/dengken_2_tex"]],
  ]);
  const filtered = filterPaintingDeps(raw);
  eq("过滤后只保留 2 条 painting 依赖", filtered.size, 2);
  eq("非 painting 键已剔除", filtered.has("live2d/aersasi_4"), false);
  eq("保留依赖列表完整", filtered.get("painting/aersasi_4").length, 2);
}

section("depCacheMatches 文件大小与总索引 CRC32 双校验");
{
  const cached = {
    size: 4200000,
    crc32: "abcd1234",
    entries: [["painting/a", ["painting/a_tex"]]],
  };
  eq("大小与 CRC 均一致时命中", depCacheMatches(cached, 4200000, "abcd1234"), true);
  eq("dependencies 文件大小变化时失效", depCacheMatches(cached, 4200001, "abcd1234"), false);
  eq("hashes.csv CRC32 变化时失效", depCacheMatches(cached, 4200000, "9999ffff"), false);
  eq("缓存缺失时返回 false", depCacheMatches(null, 4200000, "abcd1234"), false);
}

finish();
