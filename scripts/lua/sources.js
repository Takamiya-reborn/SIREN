// Lua 域 Node 文件 I/O 边界：设备直解数据源与 luabuilds 缓存。
// 内核模块（lua/sharecfg/luachunk/scripts64/luaText）不 import node:fs，
// 落盘/读盘收敛在本模块与 CLI 壳。

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { unpackScripts64 } from "./scripts64.js";
import { decodeLuachunk, decodeLuachunkModule } from "./luachunk.js";
import { decodeSharecfg } from "./sharecfg.js";
import { renderSharecfgTable } from "./luaText.js";

// luabuilds 缓存：.tmp/bundles/scripts64（加密）→ .tmp/luabuilds/{manifest.json,blobs.bin}。
// manifest.md5 对不上（版本更新）即整包重解（Scipio 解密 + LZMA ~10s）。无脚本包返回 null。
function ensureLuabuildsCache(root) {
  const blobPath = resolve(root, ".tmp", "bundles", "scripts64");
  if (!existsSync(blobPath)) return null;
  const buf = readFileSync(blobPath);
  const md5 = createHash("md5").update(buf).digest("hex");
  const cacheDir = resolve(root, ".tmp", "luabuilds");
  const manifestPath = join(cacheDir, "manifest.json");
  let manifest = null;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {}
  if (!manifest || manifest.md5 !== md5) {
    const assets = unpackScripts64(buf);
    const parts = [];
    const index = {};
    let off = 0;
    for (const [name, bytes] of assets) {
      index[name] = [off, bytes.length];
      parts.push(bytes);
      off += bytes.length;
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "blobs.bin"), Buffer.concat(parts));
    manifest = { md5, assets: index };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    console.log(`luabuilds 缓存已重建: ${assets.size} 个脚本资产`);
  }
  const blobs = readFileSync(join(cacheDir, "blobs.bin"));
  const readAsset = (name) => {
    const e = manifest.assets[name];
    return e ? blobs.subarray(e[0], e[0] + e[1]) : null;
  };
  return { readAsset };
}

// 设备直解表 → 规范 Lua 文本（导出给 gen_catalog 的 name_code 等单表消费方）。
// luabuilds（脚本侧）与 sharecfgdata（数据侧）两路，单表失败落 null 由调用方降级。
export function loadDeviceLuaTexts(root) {
  return renderDeviceTexts(root);
}

function renderDeviceTexts(root) {
  const out = {};
  const cache = ensureLuabuildsCache(root);
  if (cache) {
    const renderChunk = (asset, prefix, style) => {
      const a = cache.readAsset(asset);
      if (!a) return null;
      try {
        return renderSharecfgTable(prefix, decodeLuachunk(a), style);
      } catch {
        return null;
      }
    };
    out.shipL2d = renderChunk("ship_l2d.lua", "pg.base.ship_l2d", "bracket");
    out.mainuiShift = renderChunk(
      "ship_skin_newmainui_shift.lua",
      "pg.base.ship_skin_newmainui_shift",
      "bracket",
    );
    out.characterVoice = renderChunk(
      "character_voice.lua",
      "pg.base.character_voice",
      "dot",
    );
    out.spineExpression = renderChunk(
      "ship_skin_expression.lua",
      "pg.base.ship_skin_expression",
      "dot",
    );
    out.spineExpressionEx = renderChunk(
      "ship_skin_expression_ex.lua",
      "pg.base.ship_skin_expression_ex",
      "dot",
    );
    out.skinWordsExtra = renderChunk(
      "ship_skin_words_extra.lua",
      "pg.base.ship_skin_words_extra",
      "bracket",
    );
    out.nameCode = renderChunk("name_code.lua", "pg.base.name_code", "bracket");
    // spinepaintingconst 是 class("名") 装配形态的 view 常量脚本（字段挂模块返回表，
    // 非 _ENV 根赋值），走模块返回值解码取 ship_drag_datas；缺失/解码失败落 null
    // 由调用方降级（产物无 dragData 字段）
    const spineConstAsset = cache.readAsset("SpinePaintingConst.lua");
    if (spineConstAsset) {
      try {
        out.spineDragConst =
          decodeLuachunkModule(spineConstAsset)?.ship_drag_datas ?? null;
      } catch {
        out.spineDragConst = null;
      }
    } else out.spineDragConst = null;
  } else out.spineDragConst = null;
  // sharecfgdata 数据侧（设备直解，gen_catalog 同源）
  const renderData = (table, prefix) => {
    const path = resolve(root, ".tmp", "bundles", "sharecfgdata", table);
    if (!existsSync(path)) return null;
    try {
      return renderSharecfgTable(prefix, decodeSharecfg(readFileSync(path)), "bracket", true);
    } catch {
      return null;
    }
  };
  out.shipSkinTemplate = renderData("ship_skin_template", "pg.base.ship_skin_template");
  out.skinWords = renderData("ship_skin_words", "pg.base.ship_skin_words");
  return out;
}

// 烘焙数据源（l2d.json / profile.json / spine 表情与拖拽烘焙），全部来自设备直解：
// 表文本由 scripts64 luabuilds + sharecfgdata bundle 渲染，spineDragConst 为
// spinepaintingconst 模块直解的 ship_drag_datas 对象；单表缺失落 null 由调用方
// 按表降级；shipL2d 与 shipSkinTemplate 双缺时整体返回 null（烘焙跳过）。
export function loadLuaSources(root) {
  const lua = renderDeviceTexts(root);
  if (!lua.shipL2d || !lua.shipSkinTemplate) return null;
  return lua;
}
