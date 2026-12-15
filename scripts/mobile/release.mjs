// 一键发版：写回版本号 -> 复用 build_apk.mjs 全量构建 -> 产物归档 release/SIREN-v<版本>.apk。
//
// 用法:
//     npm run release 0.1.1        （或 node scripts/release.mjs 0.1.1，允许 0.1.1 / v0.1.1）
//
// 做的事:
//     1. 把版本写回 android/app/build.gradle：
//        - versionName = <版本>
//        - versionCode = major*10000 + minor*100 + patch（0.1.1 -> 101，随版本确定性增长）
//     2. 同步 package.json 的 "version" 字段（仅元数据一致性，不影响 APK）
//     3. 调 scripts/build_apk.mjs（debug 包，debug 签名可直接安装；构建链路环境见其文件头）
//     4. android/SIREN.apk -> release/SIREN-v<版本>.apk（同名旧包覆盖；与 npm run apk
//        的开发产物分开，release/ 是 gitignore 目录）
//
// 版本号唯一来源是 build.gradle；package.json 只跟随写回，单独改它不影响 APK。

import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const die = (msg) => {
  console.error(`[release] ${msg}`);
  process.exit(1);
};

// 1) 解析并校验版本号
const raw = process.argv[2];
if (!raw) die("用法: npm run release <版本号>（如 npm run release 0.1.1）");
const version = raw.replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+$/.test(version))
  die(`版本号 "${raw}" 不合法：需要 major.minor.patch 三段数字（如 0.1.1）`);
const [major, minor, patch] = version.split(".").map(Number);
const versionCode = major * 10000 + minor * 100 + patch;

// 2) 写回 build.gradle（版本号唯一来源）
const gradlePath = path.join(root, "android", "app", "build.gradle");
const gradle = fs.readFileSync(gradlePath, "utf8");
let gradleNew = gradle.replace(
  /versionCode\s+\d+/,
  `versionCode ${versionCode}`,
);
gradleNew = gradleNew.replace(
  /versionName\s+"[^"]*"/,
  `versionName "${version}"`,
);
if (
  !gradleNew.includes(`versionCode ${versionCode}`) ||
  !gradleNew.includes(`versionName "${version}"`)
)
  die(`${gradlePath} 缺 versionCode/versionName 行，写回中止`);
fs.writeFileSync(gradlePath, gradleNew);
console.log(
  `[release] build.gradle: versionCode ${versionCode}, versionName ${version}`,
);

// 3) 同步 package.json（元数据一致性）
const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (pkg.version !== version) {
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  console.log(`[release] package.json: version ${version}`);
}

// 4) 复用 build_apk.mjs 全量构建（vite build -> cap sync -> gradle assembleDebug）
const buildScript = path.join(root, "scripts", "mobile", "build_apk.mjs");
console.log("[release] 开始构建（debug 包）...");
const r = spawnSync(process.execPath, [buildScript], {
  stdio: "inherit",
  shell: process.platform === "win32",
  cwd: root,
});
if (r.status !== 0) die(`build_apk.mjs 退出码 ${r.status}，发版中止`);

// 5) 产物归档：android/SIREN.apk -> release/SIREN-v<版本>.apk（改名，不与开发产物双份并存）
const built = path.join(root, "android", "SIREN.apk");
if (!fs.existsSync(built)) die(`构建未产出 ${built}`);
const outDir = path.join(root, "release");
fs.mkdirSync(outDir, { recursive: true });
const target = path.join(outDir, `SIREN-v${version}.apk`);
fs.rmSync(target, { force: true });
fs.renameSync(built, target);

// 6) 清理旧版本包：release/ 只保留本次产物（历史回溯走 git tag apk-v*，不留 APK 文件）
for (const name of fs.readdirSync(outDir)) {
  if (/^SIREN-v\d+\.\d+\.\d+\.apk$/.test(name) && name !== path.basename(target)) {
    fs.rmSync(path.join(outDir, name), { force: true });
    console.log(`[release] 清理旧包: ${name}`);
  }
}

const mb = (fs.statSync(target).size / 1024 / 1024).toFixed(1);
console.log(
  `[release] 完成: release/SIREN-v${version}.apk（versionCode ${versionCode}，debug 包，${mb}MB）\n` +
    `[release] 安装: adb install -r release/SIREN-v${version}.apk`,
);
