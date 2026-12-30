// 应用自更新的纯版本逻辑（无 vue/@capacitor 依赖，供单测直测）：
// 资产命名即协议 —— release.mjs 产物 SIREN-vX.Y.Z.apk 原名上传 GitHub Release。

const ASSET_PATTERN = /^SIREN-v(\d+)\.(\d+)\.(\d+)\.apk$/;

/** v0.5.0 / 0.5.0 -> 500（与 release.mjs 的 versionCode 推导同式）；不匹配返回 null */
export function parseVersionCode(tag) {
  const m = /v?(\d+)\.(\d+)\.(\d+)$/.exec(String(tag));
  if (!m) return null;
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

/** 从 GitHub release JSON 提取更新包资产（找不到 SIREN-vX.Y.Z.apk 返回 null） */
export function pickUpdateAsset(release) {
  if (!release || !Array.isArray(release.assets)) return null;
  for (const asset of release.assets) {
    const m = ASSET_PATTERN.exec(asset.name);
    if (!m) continue;
    return {
      version: `${m[1]}.${m[2]}.${m[3]}`,
      versionCode: Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]),
      url: asset.browser_download_url,
      size: Number(asset.size),
    };
  }
  return null;
}

/** 远端比本地新（双 null 防御：任一侧版本解析失败不算更新） */
export function isNewer(remoteCode, localCode) {
  return remoteCode != null && localCode != null && remoteCode > localCode;
}
