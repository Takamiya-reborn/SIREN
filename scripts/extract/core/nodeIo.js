// Node 文件 I/O 边界（bundle 域）：内核模块不 import node:fs，落盘/读盘都
// 收敛在本模块、Lua 域的 lua/sources.js 与 CLI 壳。

import { readFileSync } from "node:fs";
import { load } from "unityfs-js";
import { Bundle } from "./bundle.js";

export async function loadBundle(path) {
  // new Uint8Array(buffer) 拷出精确大小的 ArrayBuffer：readFileSync 的小文件走 8KB Buffer 池，
  // 直接传 Buffer 时 unityfs-js 取 source.buffer 会带上池内偏移，解析出 undefined
  const manager = await load(new Uint8Array(readFileSync(path)));
  return new Bundle(manager);
}
