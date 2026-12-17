// scripts64 luabuilds chunk 解码（平台无关）：解码 scripts64 bundle 里的
// LuaJIT v2 dump（带头记录流），产出 { 根赋值键 -> 表对象 } 映射。
// 本模块不做文件 I/O，缓冲来源由调用方提供。
//
// 与 sharecfgdata（sharecfg.js，无头）的差异仅在文件头：
//   [ESC 0x4c 0x4a][版本字节 2][dumpflags]
// 其后与 sharecfgdata 完全同构：{ [uleb size][记录] }* + [0x00] 终止，
// 记录编码与操作码语义见 sharecfg.js 头注释。同一编译管线产出，
// 数据构造仍只用 12-op 子集（ship_l2d 全量直方图实证）。
//
// 记录为文件级整块：一条记录内 pg.base.<表名> = {...} 整表构造（多根赋值），
// 由 sharecfg.js 的 decodeRecords 统一收集。

import { decodeRecords, decodeModuleRet } from "./sharecfg.js";

const LUAJIT_HEADER_SIZE = 5;

// 剥头并校验，返回记录流起始偏移之后的解码输入
function stripHeader(bin) {
  if (
    bin.length < LUAJIT_HEADER_SIZE ||
    bin[0] !== 0x1b ||
    bin[1] !== 0x4c ||
    bin[2] !== 0x4a
  ) {
    throw new Error("缺少 LuaJIT dump 魔数（ESC LJ）");
  }
  if (bin[3] !== 2) throw new Error(`不支持的 dump 版本 ${bin[3]}`);
  return bin;
}

// 解码带头 luabuilds chunk：{ 根赋值键 -> 表对象 } Map
export function decodeLuachunk(bin) {
  return decodeRecords(stripHeader(bin), LUAJIT_HEADER_SIZE);
}

// 解码带头 luabuilds chunk 的模块返回表：class("名") 装配形态的 view 常量脚本
// （字段挂返回表而非 _ENV 根赋值，如 SpinePaintingConst.lua 的 ship_drag_datas）；
// 数据表形态脚本无返回值，返回 null
export function decodeLuachunkModule(bin) {
  return decodeModuleRet(stripHeader(bin), LUAJIT_HEADER_SIZE);
}
