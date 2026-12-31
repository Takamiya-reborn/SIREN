// thumbStore 单测：单 SQLite 文件缩略图仓库的读写往返、旧 .tmp/thumbs 逐 PNG 目录
// 迁移回收、跨连接持久性、meta 维护句柄。临时目录经 SIREN_TMP_ROOT 注入（模块加载
// 前设置），不碰真实目录。node:sqlite 降级分支难在单进程内模拟（单例已定型），不覆盖。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "siren-thumb-store-"));
process.env.SIREN_TMP_ROOT = tmp;

const { suite } = await import("../helpers/suite.mjs");
const store = await import("../../dev/thumbStore.js");

const { check, eq, section, finish } = suite("thumb store");

const LEGACY_DIR = path.join(tmp, ".tmp", "thumbs");
const PACK_PATH = path.join(tmp, "public", "thumbs.sqlite");

section("旧目录迁移");
fs.mkdirSync(LEGACY_DIR, { recursive: true });
const pngA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const pngB = Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6, 7, 8]);
fs.writeFileSync(path.join(LEGACY_DIR, "a_1.png"), pngA);
fs.writeFileSync(path.join(LEGACY_DIR, "b_2.png"), pngB);
// 非 png 残留物不迁移、目录不回收
fs.writeFileSync(path.join(LEGACY_DIR, "stray.txt"), "keep");

await store.ensureThumbStore();
eq("旧 png 迁移入库且字节一致", Buffer.compare(store.thumbGet("a_1"), pngA), 0);
eq("旧 png 迁移入库 b_2", Buffer.compare(store.thumbGet("b_2"), pngB), 0);
check("源文件已删除", !fs.existsSync(path.join(LEGACY_DIR, "a_1.png")));
check("非 png 残留物保留", fs.existsSync(path.join(LEGACY_DIR, "stray.txt")));
check("迁移完成后目录未误删（有残留物）", fs.existsSync(LEGACY_DIR));

section("读写往返");
const pngC = Buffer.from([0x01, 0xff, 0x00, 0x7f]);
store.thumbPut("c_3", pngC, "abc123");
eq("put 后 get 字节一致", Buffer.compare(store.thumbGet("c_3"), pngC), 0);
eq("源哈希随条目入库", store.thumbHashOf("c_3"), "abc123");
eq("has 命中", store.thumbHas("c_3"), true);
eq("未命中 has", store.thumbHas("zzz"), false);
eq("未命中 get 返回 null", store.thumbGet("zzz"), null);
eq("未命中哈希返回 null", store.thumbHashOf("zzz"), null);
store.thumbPut("c_3", pngB); // 同名覆盖（不带哈希 = 清空记账）
eq("覆盖写生效", Buffer.compare(store.thumbGet("c_3"), pngB), 0);
eq("覆盖写清空哈希", store.thumbHashOf("c_3"), null);
store.thumbSetHash("c_3", "def456");
eq("补记账生效", store.thumbHashOf("c_3"), "def456");

section("单文件形态");
check("仓库是单文件", fs.existsSync(PACK_PATH) && !fs.statSync(PACK_PATH).isDirectory());
check("运行期无 -wal/-shm 残留", !fs.existsSync(`${PACK_PATH}-wal`) && !fs.existsSync(`${PACK_PATH}-shm`));

section("跨连接持久");
const store2 = await import("../../dev/thumbStore.js?reopen");
await store2.ensureThumbStore();
eq("第二个连接读到已入库内容", Buffer.compare(store2.thumbGet("a_1"), pngA), 0);

section("meta 与孤儿清理");
store.thumbSetMeta("version", "9.9");
eq("meta 写读往返", store.thumbGetMeta("version"), "9.9");
store.thumbPrune(["a_1"]);
eq("孤儿被清理", store.thumbHas("b_2"), false);
eq("保留集不受影响", store.thumbHas("a_1"), true);
eq("孤儿 get 返回 null", store.thumbGet("c_3"), null);

store.thumbClose();
store2.thumbClose();
fs.rmSync(tmp, { recursive: true, force: true });
finish();
