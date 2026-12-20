// scanModels 哨兵识别单测：合成临时目录摆三类皮肤（l2d / spine / image），不依赖真实资产。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { suite } from "../helpers/suite.mjs";
import { scanModels } from "../../dev/models.js";

const { check, eq, finish, section } = suite("模型清单扫描");

const root = mkdtempSync(join(tmpdir(), "scan-models-"));
mkdirSync(join(root, "charA", "sk_l2d"), { recursive: true });
mkdirSync(join(root, "charA", "sk_spine"), { recursive: true });
mkdirSync(join(root, "charB", "sk_img"), { recursive: true });
mkdirSync(join(root, "changeskin", "ovr"), { recursive: true });

writeFileSync(join(root, "charA", "sk_l2d", "sk_l2d.model3.json"), "{}");
writeFileSync(
  join(root, "charA", "sk_l2d", "sk_l2d.l2d.json"),
  JSON.stringify({ name: "L2D名" }),
);
writeFileSync(
  join(root, "charA", "sk_spine", "sk_spine.spine.json"),
  JSON.stringify({ name: "Spine名" }),
);
writeFileSync(join(root, "charA", "sk_spine", "sk_spine.atlas"), "");
// 缩略图哨兵（烘焙端随立绘产出；本条只给立绘皮肤，L2D/spine 条目无 thumb 字段）
writeFileSync(join(root, "charB", "sk_img", "sk_img.thumb.png"), "");
writeFileSync(
  join(root, "charB", "sk_img", "sk_img.image.json"),
  JSON.stringify({
    type: "image",
    name: "立绘名",
    file: "sk_img.png",
    width: 100,
    height: 50,
  }),
);

section("哨兵识别");
const models = scanModels(root);
const byId = Object.fromEntries(models.map((m) => [m.id, m]));
eq("条目数（changeskin 保留目录排除）", models.length, 3);
check(
  "l2d 条目无 type、url 指 model3.json",
  byId.sk_l2d?.url.endsWith("sk_l2d.model3.json") &&
    byId.sk_l2d?.type === undefined,
);
check(
  "spine 条目 type=spine、url 指 spine.json",
  byId.sk_spine?.type === "spine" &&
    byId.sk_spine?.url.endsWith("sk_spine.spine.json"),
);
check(
  "image 条目 type=image、url 指 image.json",
  byId.sk_img?.type === "image" &&
    byId.sk_img?.url.endsWith("sk_img.image.json"),
);
eq("显示名取元数据 name", byId.sk_img?.name, "立绘名");
check(
  "缩略图哨兵在位落 thumb URL、无产物条目不落字段",
  byId.sk_img?.thumb?.endsWith("sk_img.thumb.png") &&
    byId.sk_l2d?.thumb === undefined &&
    byId.sk_spine?.thumb === undefined,
);

rmSync(root, { recursive: true, force: true });
finish();
