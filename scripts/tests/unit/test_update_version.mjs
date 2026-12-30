// 应用自更新版本逻辑单测：parseVersionCode / pickUpdateAsset / isNewer 纯函数。
// 全合成数据，不依赖网络与真实资产。
import { suite } from "../helpers/suite.mjs";
import { parseVersionCode, pickUpdateAsset, isNewer } from "../../../src/mobile/updateVersion.js";

const { check, eq, section, finish } = suite("自更新版本逻辑");

section("parseVersionCode");
eq("带 v 前缀", parseVersionCode("v0.5.0"), 500);
eq("不带前缀", parseVersionCode("0.5.0"), 500);
eq("三位进位", parseVersionCode("v1.2.3"), 10203);
eq("两位 minor", parseVersionCode("v0.10.0"), 1000);
eq("垃圾串回 null", parseVersionCode("latest"), null);
eq("空串回 null", parseVersionCode(""), null);

section("pickUpdateAsset");
const release = {
  tag_name: "v0.6.0",
  assets: [
    { name: "README.txt", size: 12, browser_download_url: "https://x/readme" },
    {
      name: "SIREN-v0.6.0.apk",
      size: 18874368,
      browser_download_url: "https://x/SIREN-v0.6.0.apk",
    },
    {
      name: "SIREN-v0.5.0.apk",
      size: 1,
      browser_download_url: "https://x/old.apk",
    },
  ],
};
const asset = pickUpdateAsset(release);
eq("命中首个 APK 资产", asset.version, "0.6.0");
eq("versionCode 推导", asset.versionCode, 600);
eq("size 透传", asset.size, 18874368);
eq("url 透传", asset.url, "https://x/SIREN-v0.6.0.apk");
check("无 APK 资产回 null", pickUpdateAsset({ assets: [{ name: "a.zip" }] }) === null);
check("assets 缺失回 null", pickUpdateAsset({}) === null);
check("null 回 null", pickUpdateAsset(null) === null);

section("isNewer：相等/降级/非法版本不升级");
check("远端新", isNewer(600, 500));
check("相等不算更新", !isNewer(500, 500));
check("降级不算更新", !isNewer(400, 500));
check("远端 null 不算更新", !isNewer(null, 500));
check("本地 null 不算更新", !isNewer(600, null));
check("双 null 不算更新", !isNewer(null, null));

finish();
