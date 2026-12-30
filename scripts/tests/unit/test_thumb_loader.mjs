// 侧栏缩略图文件名匹配与移动端虚拟路径解析单测。
import { suite } from "../helpers/suite.mjs";
import { resolveShipyardIconName } from "../../../src/mobile/thumbLoader.js";
import { registerAssets, resolveAsset } from "../../../src/platform/assets.js";
import { decodeAstcRgba } from "../../extract/core/texture.js";

const { eq, section, finish } = suite("侧栏缩略图与 ASTC 解码");

section("resolveShipyardIconName 大小写、双形态、_asmr 与热更覆盖 APK");
{
  const apkEntry = { source: "apk", apkPath: "/data/app/base.apk", entryName: "assets/AssetBundles/shipyardicon/nuomandi_2" };
  const hotfixEntry = { source: "file", path: "/sdcard/Android/data/com.bilibili.azurlane/files/AssetBundles/shipyardicon/nuomandi_2" };
  const altEntry = { source: "apk", apkPath: "/data/app/base.apk", entryName: "assets/AssetBundles/shipyardicon/yunlong_2" };
  const iconMap = new Map([
    ["nuomandi_2", apkEntry],
    ["lafeiii_3", { source: "apk", apkPath: "/data/app/base.apk", entryName: "assets/AssetBundles/shipyardicon/lafeiII_3" }],
    ["yunlong_2", altEntry],
    ["hu_2", { source: "apk", apkPath: "/data/app/base.apk", entryName: "assets/AssetBundles/shipyardicon/hu_2" }],
  ]);
  // 模拟热更新目录覆盖同名 APK 条目
  iconMap.set("nuomandi_2", hotfixEntry);
  eq("热更新条目优先于 APK", resolveShipyardIconName("nuomandi_2", iconMap), hotfixEntry);
  eq("大小写不敏感命中 APK 条目", resolveShipyardIconName("lafeiII_3", iconMap)?.source, "apk");
  eq("双形态基底缺失时回退 alt 名", resolveShipyardIconName("yunlong_3", iconMap, "yunlong_2"), altEntry);
  eq("ASMR 变体剥离 _asmr 后缀命中", resolveShipyardIconName("hu_2_asmr", iconMap)?.entryName, "assets/AssetBundles/shipyardicon/hu_2");
  eq("不存在返回 null", resolveShipyardIconName("not_exist", iconMap), null);
}

section("resolveAsset 翻译移动端 siren:// 缩略图地址");
{
  eq("默认桌面直通", resolveAsset("/models/a/a.thumb.png"), "/models/a/a.thumb.png");
  registerAssets({
    resolve: (url) => (url.startsWith("siren://") ? `blob:https://localhost/${url.slice(8)}` : url),
  });
  eq(
    "移动端 siren:// 转 blob URL",
    resolveAsset("siren://s1/nuomandi/nuomandi_2/nuomandi_2.thumb.png"),
    "blob:https://localhost/s1/nuomandi/nuomandi_2/nuomandi_2.thumb.png",
  );
  eq("空值原样返回", resolveAsset(null), null);
}

section("decodeAstcRgba 非块对齐尺寸（216x289）解码");
{
  const w = 216;
  const h = 289;
  const data = new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4) * 16);
  const res = await decodeAstcRgba(
    { name: "test_icon", width: w, height: h, textureFormat: "ASTC_RGBA_4x4", data },
    null,
    { flip: true },
  );
  eq("解码宽匹配", res.width, w);
  eq("解码高匹配", res.height, h);
  eq("RGBA 字节长度正确", res.rgba.length, w * h * 4);
}

finish();
