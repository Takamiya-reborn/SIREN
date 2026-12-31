// 缩略图磁盘缓存仓库：单 SQLite 文件（node:sqlite 内建，零依赖）代替逐 PNG 落盘。
// 全量预热是 2500 张几百 KB 的小文件——逐张落盘会在 NTFS MFT 留 2500 条记录，
// 单文件容器后文件表只占 1 条，读取也不再逐张 open/close。
// 落位 public/（与 catalog.json 同区的用户侧本地产物，.gitignore 排除；.tmp 是管线工作区）。
// 旧 .tmp/thumbs/*.png 在仓库首次打开时一次性迁移入库（事务提交后再删源文件，
// 中途崩溃只是留下重复，下次 INSERT OR IGNORE 收敛）；node:sqlite 不可用（老 Node）
// 或仓库打不开时自动降级回逐 PNG 目录，调用方无感。清理项：npm run clear。

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

// 根目录可经 SIREN_TMP_ROOT 注入（单测隔离用，不碰真实目录）
const ROOT = process.env.SIREN_TMP_ROOT
  ? resolve(process.env.SIREN_TMP_ROOT)
  : resolve(import.meta.dirname, "..", "..");
const PACK_PATH = resolve(ROOT, "public", "thumbs.sqlite");
const LEGACY_DIR = resolve(ROOT, ".tmp", "thumbs");

let db = null; // DatabaseSync 实例（懒建，首次 ensureThumbStore 后常驻）
let legacyMode = false; // 降级逐 PNG 目录（.tmp/thumbs/）标志
let initPromise = null;

/** 打开仓库（幂等）：首次调用建表并迁移旧目录，之后所有 thumb* 调用前必须已 await 过一次 */
export function ensureThumbStore() {
  initPromise ??= (async () => {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      mkdirSync(resolve(ROOT, "public"), { recursive: true });
      mkdirSync(resolve(ROOT, ".tmp"), { recursive: true });
      db = new DatabaseSync(PACK_PATH);
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(
        "CREATE TABLE IF NOT EXISTS thumbs(name TEXT PRIMARY KEY, png BLOB NOT NULL, hash TEXT)",
      );
      // 旧库升级：无 hash 列（哈希差分对账用，存产图时设备侧 hashes.csv 的源 MD5）则补列
      const cols = db
        .prepare("PRAGMA table_info(thumbs)")
        .all()
        .map((c) => c.name);
      if (!cols.includes("hash")) db.exec("ALTER TABLE thumbs ADD COLUMN hash TEXT");
      db.exec(
        "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)",
      );
      migrateLegacyDir();
    } catch (err) {
      // 打不开（老 Node 缺 node:sqlite / 磁盘 / 权限）：缓存是加速层，降级不拖垮服务
      console.warn("[thumb-store] 单文件仓库不可用，降级逐 PNG 目录:", err.message);
      legacyMode = true;
      db = null;
    }
  })();
  return initPromise;
}

/** 旧 .tmp/thumbs/*.png 迁移入库：先全部 INSERT OR IGNORE（事务），提交成功后再删源文件 */
function migrateLegacyDir() {
  if (!existsSync(LEGACY_DIR)) return;
  const files = readdirSync(LEGACY_DIR).filter((f) => f.endsWith(".png"));
  if (files.length) {
    const insert = db.prepare(
      "INSERT OR IGNORE INTO thumbs(name, png) VALUES(?, ?)",
    );
    db.exec("BEGIN");
    try {
      for (const f of files) {
        insert.run(f.replace(/\.png$/, ""), readFileSync(join(LEGACY_DIR, f)));
      }
      db.exec("COMMIT");
      for (const f of files) unlinkSync(join(LEGACY_DIR, f));
      console.info(
        `[thumb-store] 旧缩略图目录迁移入库 ${files.length} 张（.tmp/thumbs 已回收）`,
      );
    } catch (err) {
      db.exec("ROLLBACK");
      console.warn("[thumb-store] 旧缩略图迁移失败，保留源文件:", err.message);
    }
  }
  try {
    rmdirSync(LEGACY_DIR); // 已空才删得掉；残留非 png 文件时保留目录
  } catch {}
}

/** 缓存命中判定（同步，调用方须先 ensureThumbStore 过） */
export function thumbHas(name) {
  if (legacyMode) return existsSync(join(LEGACY_DIR, `${name}.png`));
  return db.prepare("SELECT 1 FROM thumbs WHERE name = ?").get(name) != null;
}

/** 读 PNG 字节（同步，未命中返回 null；调用方须先 ensureThumbStore 过） */
export function thumbGet(name) {
  if (legacyMode) {
    const f = join(LEGACY_DIR, `${name}.png`);
    return existsSync(f) ? readFileSync(f) : null;
  }
  const row = db.prepare("SELECT png FROM thumbs WHERE name = ?").get(name);
  return row ? Buffer.from(row.png) : null;
}

/** 写 PNG 字节（调用方须先 ensureThumbStore 过）；hash = 产图时设备侧 hashes.csv 的源 MD5（差分对账用，APK 档无哈希存 null） */
export function thumbPut(name, png, hash = null) {
  if (legacyMode) {
    mkdirSync(LEGACY_DIR, { recursive: true });
    writeFileSync(join(LEGACY_DIR, `${name}.png`), png);
    return;
  }
  db.prepare(
    "INSERT OR REPLACE INTO thumbs(name, png, hash) VALUES(?, ?, ?)",
  ).run(name, png, hash);
}

/** 读条目记录的源哈希（未命中/无哈希/legacy 返回 null；调用方须先 ensureThumbStore 过） */
export function thumbHashOf(name) {
  if (legacyMode) return null;
  return db.prepare("SELECT hash FROM thumbs WHERE name = ?").get(name)?.hash ?? null;
}

/** 补记账：只更新源哈希不重产图（旧条目首次对账时从设备侧清单回填） */
export function thumbSetHash(name, hash) {
  if (legacyMode || !db) return;
  db.prepare("UPDATE thumbs SET hash = ? WHERE name = ?").run(hash, name);
}

/** 关闭仓库连接（单测收尾释放文件句柄；服务端常驻进程不调） */
export function thumbClose() {
  try {
    db?.close();
  } catch {}
  db = null;
  initPromise = null;
}

// ---- 自动维护句柄（预热端做版本对账与孤儿清理用；legacy 降级无元数据，一律 no-op）----

export function thumbGetMeta(key) {
  if (legacyMode || !db) return null;
  return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
}

export function thumbSetMeta(key, value) {
  if (legacyMode || !db) return;
  db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)").run(key, value);
}

/** 孤儿清理：删掉不在当前目录候选集里的条目（皮肤目录重生成后已移除的条目） */
export function thumbPrune(names) {
  if (legacyMode || !db) return;
  const keep = new Set(names);
  const rows = db.prepare("SELECT name FROM thumbs").all();
  const del = db.prepare("DELETE FROM thumbs WHERE name = ?");
  db.exec("BEGIN");
  try {
    for (const r of rows) if (!keep.has(r.name)) del.run(r.name);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
