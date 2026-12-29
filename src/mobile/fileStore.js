// 资产会话库：虚拟路径空间 -> blob URL 的内存层 + cacheDir 持久层（两层设计）。
//
// 服务机制只有一套（blob URL）：App 产物不在磁盘静态目录里，原生 shouldInterceptRequest
// 方案要求产物落盘且跨桥拷贝；blob 与 Capacitor 默认 origin（https://localhost）同源，
// fetch/XHR/引擎加载全部可用。硬约束：blob 不能做相对解析基座，相对拼接必须在
// 虚拟路径空间完成（src/platform/assets.js 的 modelDir/metaSibling 均是字符串拼接，
// 天然兼容），只有取数边界（resolve）翻译成 blob URL。
//
// 持久层是透明加速器：提取产物同步进内存 Blob（主路径），异步写 Android cacheDir
// （系统管理的缓存区——卸载/清除数据即净）；下次加载同皮肤命中缓存则直接水合，
// 跳过提取。失效键 = 皮肤 id + bundle 大小；重提取前整目录清空重建（purge），
// 目录内容恒等于一次提取的产物集合，不留上次提取的孤儿文件。

import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { isAstcBin, parseAstcBinHeader } from "./astcBin.js";
import { registerAstcUrl, releaseBlobTexture } from "./astcTexture.js";

// 持久层根目录（Directory.Cache 下）：与桌面 models/ 布局同构
const CACHE_BASE = "models";
// 提取会话失效元数据文件名：记录 dir -> { id, bundleSize }，bundle 变了即重提取
const CACHE_META = "_cache.json";
// 缓存产物集版本：提取逻辑变化（产物名/贴图形态/副烘增减）时 bump，启动清扫据此整
// 目录清除旧版本缓存。旧版本 meta 无此字段，升级 APK 后旧缓存一次性清空、按需重提取
const CACHE_SCHEMA = 3;

const isNative = () => Capacitor.isNativePlatform();

// 过桥分块：Capacitor 桥的 data 是整段 base64 字符串，Java 侧瞬时分配 ≈ 3×分块大小
// （UTF-16 字符串 8/3 + 解码数组 4/3），6MB 分块单次 ~25MB，远低于 256MB 主进程配额下的
// 安全余量。落盘按块写 <产物>.part0..N，水合逐块读回重拼（大产物整文件过桥实测可
// OOM：141MB 桥字符串 > 堆基线 ~130MB 后的剩余空间）
const BRIDGE_CHUNK = 6 * 1024 * 1024;
// 水合直读的安全上限：超过它的非分块旧文件（分块化之前的缓存）不读，整会话按未命中
// 处理走重提取（新缓存自然分块化）
const SAFE_READ_MAX = 12 * 1024 * 1024;

// cacheDir 内递归列文件（@capacitor/filesystem readdir 不递归）
async function walkDir(base, rel = "") {
  const out = [];
  const { files } = await Filesystem.readdir({
    path: joinSafe(base, rel),
    directory: Directory.Cache,
  });
  for (const f of files) {
    const child = rel ? `${rel}/${f.name}` : f.name;
    if (f.type === "directory") out.push(...(await walkDir(base, child)));
    else out.push({ rel: child, size: f.size });
  }
  return out;
}

function joinSafe(...parts) {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

class FileStore {
  constructor() {
    // sessionId -> { dir, blobs: Map<rel, Blob>, urls: Map<rel, blobUrl>, bundleSize,
    //                astc: Map<rel, 头元数据> }
    this.sessions = new Map();
    this._seq = 0;
  }

  /** 新建会话：dir 是产物目录（"models/<角色>/<皮肤id>"），bundleSize 是缓存失效键 */
  open(dir, bundleSize) {
    const id = `s${++this._seq}`;
    this.sessions.set(id, {
      dir,
      bundleSize,
      blobs: new Map(),
      urls: new Map(),
      astc: new Map(),
    });
    return id;
  }

  // ASTCBIN 头嗅探：命中即记头元数据（resolve 时登记给 astcTexture 的加载注入层）；
  // 非本容器（PNG 等）字节盲直存，格式判别只在引擎侧做一次
  _sniffAstc(sessionId, rel, bytes) {
    if (!isAstcBin(bytes)) return;
    try {
      this.sessions.get(sessionId).astc.set(rel, parseAstcBinHeader(bytes));
    } catch {
      // 头残缺：按普通文件放行，引擎侧解析报错
    }
  }

  /** 提取 sink 直连入口：产物流进内存 Blob（主路径），异步落 cacheDir（加速路径） */
  async put(sessionId, rel, bytes) {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`会话不存在: ${sessionId}`);
    s.blobs.set(rel, new Blob([bytes]));
    this._sniffAstc(sessionId, rel, bytes);
    if (isNative()) this.persist(s, rel, bytes); // 异步落盘，不阻塞主路径
  }

  // 写盘串行队列：persist 是 fire-and-forget，并发 writeFile 会让多份 base64 桥拷贝
  // 同时驻留 Java 堆（配额 256MB），排队后单次瞬时占用有界
  _writeQueue = Promise.resolve();

  // 字节 → base64：Capacitor 桥对 Uint8Array 按 JSON 数组逐元素序列化（原生侧
  // org.json 解析逐字节装箱，4MB 贴图 ≈ 百 MB 级 Java 堆），过桥必须 base64 字符串
  static _b64(bytes) {
    let bin = "";
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }

  async persist(s, rel, bytes) {
    this._writeQueue = this._writeQueue.then(async () => {
      try {
        if (bytes.length <= BRIDGE_CHUNK) {
          await Filesystem.writeFile({
            path: joinSafe(CACHE_BASE, s.dir, rel),
            directory: Directory.Cache,
            data: FileStore._b64(bytes), // encoding 省略即按二进制落盘（base64 输入约定）
            recursive: true,
          });
          return;
        }
        // 大产物分块落盘（<产物>.part0..N）：整文件 base64 过桥的 Java 瞬时分配
        // 数倍于产物大小，百 MB 级贴图会 OOM（水合侧按 part 重拼）
        const parts = Math.ceil(bytes.length / BRIDGE_CHUNK);
        for (let i = 0; i < parts; i++) {
          await Filesystem.writeFile({
            path: `${joinSafe(CACHE_BASE, s.dir, rel)}.part${i}`,
            directory: Directory.Cache,
            data: FileStore._b64(bytes.subarray(i * BRIDGE_CHUNK, (i + 1) * BRIDGE_CHUNK)),
            recursive: true,
          });
        }
      } catch (e) {
        console.warn(`[fileStore] 缓存落盘失败（不影响本会话）: ${rel}`, e);
      }
    });
    return this._writeQueue;
  }

  /** 虚拟路径 -> 可 fetch 的 blob URL。虚拟形如 siren://<session>/<dir>/<rel>：
   * 会话 blob 以相对 dir 的裸键存储，解析时剥掉 dir 前缀 */
  resolve(virtualUrl) {
    const rest = virtualUrl.slice("siren://".length);
    const slash = rest.indexOf("/");
    const id = rest.slice(0, slash);
    let rel = rest.slice(slash + 1);
    const s = this.sessions.get(id);
    if (!s) throw new Error(`虚拟路径会话不存在: ${virtualUrl}`);
    if (s.dir && rel.startsWith(`${s.dir}/`)) rel = rel.slice(s.dir.length + 1);
    let url = s.urls.get(rel);
    if (!url) {
      const blob = s.blobs.get(rel);
      if (!blob) throw new Error(`虚拟路径产物不存在: ${virtualUrl}`);
      url = URL.createObjectURL(blob);
      s.urls.set(rel, url);
      const astcMeta = s.astc.get(rel);
      if (astcMeta) registerAstcUrl(url, astcMeta);
    }
    return url;
  }

  static _fromB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** 将指定会话移至最近使用位（LRU 淘汰顺序） */
  touch(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, s);
  }

  /** 淘汰超出上限的最早闲置皮肤会话（保护当前皮肤、双形态与转场会话），返回已回收的 sessionId 列表 */
  evictUnused(keepSessionIds, maxSessions = 6) {
    const keep = keepSessionIds instanceof Set ? keepSessionIds : new Set(keepSessionIds ?? []);
    const candidates = [];
    for (const [id, s] of this.sessions) {
      if (!s.dir.startsWith("changeskin")) candidates.push(id);
    }
    const evicted = [];
    let count = candidates.length;
    for (const id of candidates) {
      if (count <= maxSessions) break;
      if (keep.has(id)) continue;
      this.revoke(id);
      evicted.push(id);
      count--;
    }
    return evicted;
  }

  /**
   * 缓存命中水合：cacheDir 里该皮肤目录的文件全部读回内存，返回会话 id；
   * 未命中 / bundle 大小不符（版本变了）返回 null（调用方走提取）。
   */
  async hydrate(dir, bundleSize) {
    if (!isNative()) return null;
    // 启动清扫收尾后再读，避免清扫删目录与水合同一目录赛跑
    await this.purgeStale();
    const metaPath = joinSafe(CACHE_BASE, dir, CACHE_META);
    try {
      const { data } = await Filesystem.readFile({
        path: metaPath,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      const meta = JSON.parse(data);
      // 设备侧 bundle 更新过，或产物集版本不符（含旧版本无 schema 字段）：弃缓存；
      // 离线模式（bundleSize == null）仅校验 schema，放行完整缓存
      if (meta.schema !== CACHE_SCHEMA || (bundleSize != null && meta.bundleSize !== bundleSize)) return null;
    } catch {
      return null; // 无缓存
    }
    const id = this.open(dir, bundleSize ?? 0);
    const s = this.sessions.get(id);
    const files = await walkDir(joinSafe(CACHE_BASE, dir));
    // part 分块归组（persist 对大产物写 <rel>.partN）：baseRel -> 按 n 升序的分块清单
    const partGroups = new Map();
    const direct = [];
    for (const f of files) {
      if (f.rel === CACHE_META) continue;
      const m = f.rel.match(/^(.*)\.part(\d+)$/);
      if (m) {
        const arr = partGroups.get(m[1]) ?? [];
        arr[Number(m[2])] = f;
        partGroups.set(m[1], arr);
      } else {
        direct.push(f);
      }
    }
    // 超大非分块旧文件（分块化之前的缓存）直读会 OOM：整会话按未命中处理走重提取
    if (direct.some((f) => f.size > SAFE_READ_MAX) ||
      [...partGroups.values()].some((p) => p.some((x) => x === undefined))) {
      this.sessions.delete(id);
      return null;
    }
    const readFileBytes = async (rel) => {
      const { data } = await Filesystem.readFile({
        path: joinSafe(CACHE_BASE, dir, rel),
        directory: Directory.Cache,
      });
      // readFile 无 encoding：native 返回 base64 字符串，web 实现返回 Blob——统一解码回字节
      return data instanceof Blob
        ? new Uint8Array(await data.arrayBuffer())
        : FileStore._fromB64(data);
    };
    for (const f of direct) {
      const bytes = await readFileBytes(f.rel);
      const blob = new Blob([bytes]);
      s.blobs.set(f.rel, blob);
      // 头部 20 字节嗅探 ASTCBIN（切头读）；旧引擎无 Blob.arrayBuffer 时跳过——缓存
      // 可挂载性校验（hasAstcTextures）按扩展名兜底
      this._sniffAstc(id, f.rel, bytes);
    }
    // 分块产物逐块读回重拼（单次桥分配 = 单块），入库键恢复为逻辑 rel
    for (const [rel, parts] of partGroups) {
      const out = new Uint8Array(parts.reduce((n, p) => n + p.size, 0));
      let off = 0;
      for (const p of parts) {
        const chunk = await readFileBytes(p.rel);
        out.set(chunk, off);
        off += chunk.length;
      }
      const blob = new Blob([out]);
      s.blobs.set(rel, blob);
      this._sniffAstc(id, rel, out);
    }
    return s.blobs.size ? id : null;
  }

  /** 写缓存失效元数据（提取完成后调用）：先等写盘队列清空，否则元数据先落、文件后落，
   * 下次水合拿到残缺缓存 */
  async seal(sessionId) {
    if (!isNative()) return;
    const s = this.sessions.get(sessionId);
    try {
      await this._writeQueue;
      await Filesystem.writeFile({
        path: joinSafe(CACHE_BASE, s.dir, CACHE_META),
        directory: Directory.Cache,
        data: JSON.stringify({
          bundleSize: s.bundleSize,
          schema: CACHE_SCHEMA,
          sealedAt: Date.now(),
        }),
        encoding: Encoding.UTF8,
        recursive: true,
      });
    } catch (e) {
      console.warn("[fileStore] 缓存元数据写失败", e);
    }
  }

  /** 重提取前清空该皮肤的持久层目录：保证「一个会话目录 = 一次提取的产物集合」。
   * 弃缓存重提取时产物集会变（旧版产物名 / textureMode 切换 / 副烘增减），只写不清
   * 会让旧文件永留磁盘（孤儿残留），下次水合还连孤儿一起全量读回内存 */
  async purge(dir) {
    if (!isNative()) return;
    // 排进写盘队列串行：旧会话残余写盘先落完再删目录，避免删后被队列里的旧写复活
    this._writeQueue = this._writeQueue.then(async () => {
      try {
        await Filesystem.rmdir({
          path: joinSafe(CACHE_BASE, dir),
          directory: Directory.Cache,
          recursive: true,
        });
      } catch {
        // 目录不存在视为已净
      }
    });
    return this._writeQueue;
  }

  // 启动清扫 promise：App 启动时点火一次，hydrate 前等它收尾，保证提取写盘不与
  // 清扫删除同目录赛跑
  _sweep = null;

  /** 存量清扫：models/ 两级遍历（<角色>/<皮肤>），逐皮肤目录读 meta，缺失/损坏/
   * 产物集版本不符的整删。覆盖旧版本 APK 攒下的孤儿缓存与提取中途崩溃留下的
   * 无 meta 半成品目录；meta 在皮肤目录层，顶层是角色目录不能读 meta */
  purgeStale() {
    if (!isNative()) return;
    if (!this._sweep)
      this._sweep = (async () => {
        try {
          const { files } = await Filesystem.readdir({
            path: CACHE_BASE,
            directory: Directory.Cache,
          });
          for (const f of files) {
            if (f.type !== "directory") continue;
            let skins;
            try {
              skins = (await Filesystem.readdir({
                path: joinSafe(CACHE_BASE, f.name),
                directory: Directory.Cache,
              })).files;
            } catch {
              continue; // 角色目录读失败留给下次清扫
            }
            for (const g of skins) {
              if (g.type !== "directory") continue;
              const skinDir = `${f.name}/${g.name}`;
              let valid = false;
              try {
                const { data } = await Filesystem.readFile({
                  path: joinSafe(CACHE_BASE, skinDir, CACHE_META),
                  directory: Directory.Cache,
                  encoding: Encoding.UTF8,
                });
                valid = JSON.parse(data).schema === CACHE_SCHEMA;
              } catch {
                // meta 缺失/损坏：按无效缓存处理
              }
              if (valid) continue;
              try {
                await Filesystem.rmdir({
                  path: joinSafe(CACHE_BASE, skinDir),
                  directory: Directory.Cache,
                  recursive: true,
                });
                console.info(`[fileStore] 清扫过期缓存目录: ${skinDir}`);
              } catch {
                // 删除失败留给下次清扫
              }
            }
          }
        } catch (e) {
          console.warn("[fileStore] 缓存清扫失败（跳过，目录不存在视为已净）", e);
        }
      })();
    return this._sweep;
  }

  /** 会话里是否含 ASTC 产物（缓存可挂载性校验用：不支持直通的运行时须弃缓存重提取） */
  hasAstcTextures(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    for (const rel of s.blobs.keys()) {
      if (rel.endsWith(".astc")) return true;
    }
    return false;
  }

  /** 会话 ASTC 块序形态：'raw'（Unity 原始序）| 'legacy'（历史块行逆序）| null（无 ASTC） */
  astcBlockOrder(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.astc.size) return null;
    for (const meta of s.astc.values()) {
      if (!meta.rawBottomUp) return "legacy";
    }
    return "raw";
  }

  /** 会话产物数（缓存完整性诊断用） */
  sessionFileCount(sessionId) {
    return this.sessions.get(sessionId)?.blobs.size ?? 0;
  }

  /** 会话是否产出指定文件（缓存路径的产物形态判别） */
  sessionHasFile(sessionId, rel) {
    return this.sessions.get(sessionId)?.blobs.has(rel) ?? false;
  }

  /** 会话 blob 回收：释放全部 blob URL、Pixi 纹理缓存与内存表 */
  revoke(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    for (const url of s.urls.values()) {
      releaseBlobTexture(url);
      URL.revokeObjectURL(url);
    }
    s.urls.clear();
    s.blobs.clear();
    this.sessions.delete(sessionId);
  }

  /** 扫描本地已完整缓存的皮肤目录（含 _cache.json），返回 [{ id, dir, size, isChangeSkin }] */
  async listCachedSkins() {
    if (!isNative()) return [];
    let topEntries;
    try {
      topEntries = (
        await Filesystem.readdir({ path: CACHE_BASE, directory: Directory.Cache })
      ).files;
    } catch {
      return [];
    }
    const candidates = [];
    for (const f of topEntries) {
      if (f.type !== "directory") continue;
      if (f.name.startsWith("changeskin")) {
        candidates.push({ id: f.name, dir: f.name, isChangeSkin: true });
        continue;
      }
      try {
        const sub = (
          await Filesystem.readdir({
            path: joinSafe(CACHE_BASE, f.name),
            directory: Directory.Cache,
          })
        ).files;
        for (const sf of sub) {
          if (sf.type === "directory") {
            candidates.push({
              id: sf.name,
              dir: `${f.name}/${sf.name}`,
              isChangeSkin: false,
            });
          }
        }
      } catch {}
    }
    const items = [];
    for (const c of candidates) {
      try {
        const files = await walkDir(joinSafe(CACHE_BASE, c.dir));
        if (!files.some((x) => x.rel === CACHE_META)) continue;
        const size = files.reduce((sum, x) => sum + (Number(x.size) || 0), 0);
        items.push({ ...c, size });
      } catch {}
    }
    items.sort((a, b) => b.size - a.size);
    return items;
  }

  /** 删除单套皮肤的本地磁盘缓存（不动正在播放的舞台内存会话） */
  async deleteCachedSkin(dir) {
    if (!isNative() || !dir) return;
    try {
      await Filesystem.rmdir({
        path: joinSafe(CACHE_BASE, dir),
        directory: Directory.Cache,
        recursive: true,
      });
    } catch {}
  }

  /** 设置页「清除缓存」：只清 Directory.Cache 下的产物目录 */
  async clearCache() {
    if (!isNative()) return;
    try {
      await Filesystem.rmdir({
        path: CACHE_BASE,
        directory: Directory.Cache,
        recursive: true,
      });
    } catch {
      // 目录不存在视为已清
    }
  }
}

export const fileStore = new FileStore();

/** 会话虚拟根：目录基座 URL（assets.js 的 modelDir/metaSibling 都在它之上拼接） */
export const sessionUrl = (sessionId, dir) => `siren://${sessionId}/${dir}/`;
