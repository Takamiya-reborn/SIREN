// 皮肤最新排序、目录时间序合并与会话内存回收单测。
import { suite } from "../helpers/suite.mjs";
import { buildCatalog } from "../../catalog_core.js";
import { compareByNewest } from "../../../src/components/sidebar/useSkinFilters.js";
import { fileStore } from "../../../src/mobile/fileStore.js";

const { check, eq, section, finish } = suite("皮肤时间排序与会话回收");

section("buildCatalog 保留 shop_id（含双形态合并）与 default_skin");
{
  const templates = [
    { id: 100000, name: "初始舰", painting: "base_ship", ship_group: 10000, skin_type: -1, shop_id: 0 },
    { id: 100001, name: "老皮肤", painting: "old_skin", ship_group: 10000, skin_type: 4, shop_id: 70100 },
    { id: 200001, name: "新双形态", painting: "dual_l2d", ship_group: 20000, skin_type: 4, shop_id: 0 },
    { id: 200002, name: "新双形态", painting: "dual_ani", ship_group: 20000, skin_type: 4, shop_id: 71445 },
    { id: 300001, name: "誓约婚纱", painting: "oath_skin", ship_group: 30000, skin_type: 1, shop_id: 0 },
  ];
  const catalog = buildCatalog(
    templates,
    ["base_ship", "old_skin", "dual_l2d", "oath_skin"],
    "v1",
    new Map(),
    new Map(),
    new Set(["dual_ani"]),
  );
  const byP = Object.fromEntries(catalog.entries.map((e) => [e.painting, e]));
  eq("双形态合并继承非零 shop_id", byP.dual_l2d.shop_id, 71445);
  eq("默认立绘标记 default_skin", byP.base_ship.default_skin, true);
  eq("非默认婚纱不标记 default_skin", byP.oath_skin.default_skin, undefined);

  const tabs = catalog.entries.map((e) => ({
    id: e.painting,
    label: e.name,
    shopId: e.shop_id ?? 0,
    defaultSkin: !!e.default_skin,
  }));
  const sorted = [...tabs].sort(compareByNewest);
  eq("第1位为最新商城皮肤", sorted[0].id, "dual_l2d");
  eq("第2位为较早商城皮肤", sorted[1].id, "old_skin");
  eq("第3位为无 shopId 的婚纱/活动皮", sorted[2].id, "oath_skin");
  eq("末位为默认初始立绘", sorted[3].id, "base_ship");
}

section("fileStore LRU 淘汰保护当前会话与 changeskin");
{
  const s1 = fileStore.open("c1/s1", 100);
  const s2 = fileStore.open("c2/s2", 100);
  const cs = fileStore.open("changeskin_x", 100);
  const s3 = fileStore.open("c3/s3", 100);
  const s4 = fileStore.open("c4/s4", 100);
  // 触摸 s1 使其比 s2 更新，再限制保留 2 个普通会话且保护 s4
  fileStore.touch(s1);
  const evicted = fileStore.evictUnused(new Set([s4]), 2);
  eq("淘汰最老的 2 个未保护会话 (s2, s3)", evicted.join(","), `${s2},${s3}`);
  check("被保护的 s4 仍在内存", fileStore.sessions.has(s4));
  check("最近触摸的 s1 仍在内存", fileStore.sessions.has(s1));
  check("changeskin 会话不受普通上限淘汰", fileStore.sessions.has(cs));
  // 清理测试会话
  fileStore.revoke(s1);
  fileStore.revoke(s4);
  fileStore.revoke(cs);
}

finish();
