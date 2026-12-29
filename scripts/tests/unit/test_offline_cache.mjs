// 离线模式与缓存管理辅助逻辑单测。
import { suite } from "../helpers/suite.mjs";
import { enrichCachedItems } from "../../../src/mobile/cacheManager.js";

const { eq, section, finish } = suite("离线缓存管理");

section("缓存条目补齐名称与总占用统计");
{
  const catalogEntries = [
    { painting: "aersasi_4", name: "受缚的幻梦", character: "阿尔萨斯", altPaintings: ["aersasi_4_sp"] },
  ];
  const raw = [
    { id: "aersasi_4", dir: "aersasi/aersasi_4", size: 8 * 1024 * 1024, isChangeSkin: false },
    { id: "aersasi_4_sp", dir: "aersasi/aersasi_4_sp", size: 5 * 1024 * 1024, isChangeSkin: false },
    { id: "changeskin_x", dir: "changeskin_x", size: 2 * 1024 * 1024, isChangeSkin: true },
    { id: "unknown_2", dir: "unknown/unknown_2", size: 1024 * 1024, isChangeSkin: false },
  ];
  const { items, totalSize } = enrichCachedItems(raw, catalogEntries);
  eq("条目数一致", items.length, 4);
  eq("总占用字节准确累加", totalSize, 16 * 1024 * 1024);
  eq("主形态命中目录名称", items[0].label, "受缚的幻梦");
  eq("主形态附带舰名与代号", items[0].sub, "阿尔萨斯 · aersasi_4");
  eq("双形态 alt 侧同样命中目录名称", items[1].label, "受缚的幻梦");
  eq("转场缓存标注清晰", items[2].label, "换装转场缓存");
  eq("目录未命中时回退原 id", items[3].label, "unknown_2");
}

finish();
