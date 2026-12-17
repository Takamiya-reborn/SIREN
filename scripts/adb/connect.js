// adb Connect 连接层：所有要用 adb 的代码统一从这里进——命令执行、设备发现、
// 多端口同设备身份去重、serial 解析。本模块只返回值/抛错，不打印不退出，
// 呈现方式（die/console.log）由调用方决定。
//
// 设备身份去重语义：模拟器常为一个实例开多个 adb 调试端口，adb devices 会列出
// 多条；同一物理设备的各端口共享 serialno/android_id 等身份属性，据此归并。
// 以数组参数调用 adb.exe，不受 Git Bash 的 MSYS 路径转换影响，不需要 `//` 前缀。

import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const ADB_PATH = resolve(
  MODULE_DIR,
  "..",
  "..",
  "tools",
  "adb",
  "adb.exe",
);

// 设备发现/身份探测类命令的默认超时，防僵尸连接挂死调用方
const PROBE_TIMEOUT = 5000;

export class AdbError extends Error {
  constructor(message, { args = null, stdout = "", stderr = "" } = {}) {
    super(message);
    this.name = "AdbError";
    this.args = args;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

// 检测到多台不同设备：devices 为 queryDevices() 形状的在线明细，供调用方列出候选
export class AdbMultiDeviceError extends Error {
  constructor(message, devices) {
    super(message);
    this.name = "AdbMultiDeviceError";
    this.devices = devices;
  }
}

// 执行一条 adb 命令；serial 走 -s 定向。timeout 缺省不设限（pull 等长命令用），
// 设备发现类调用方自行传 PROBE_TIMEOUT。非零退出/进程失败抛 AdbError
export function adbRun(args, { serial = null, timeout = undefined } = {}) {
  const cmd = [ADB_PATH];
  if (serial) cmd.push("-s", serial);
  cmd.push(...args);
  const r = spawnSync(cmd[0], cmd.slice(1), {
    encoding: "buffer",
    timeout,
    windowsHide: true,
  });
  const out = r.stdout ? r.stdout.toString("utf8") : "";
  const err = r.stderr ? r.stderr.toString("utf8") : "";
  if (r.error) {
    const why =
      r.error.code === "ETIMEDOUT"
        ? `超时（>${timeout}ms）`
        : `启动失败: ${r.error.message}`;
    throw new AdbError(`adb ${args.join(" ")} ${why}`, {
      args,
      stdout: out,
      stderr: err,
    });
  }
  if (r.status !== 0) {
    throw new AdbError(
      `adb ${args.join(" ")} 失败:\n${err.trim() || out.trim() || `exit ${r.status}`}`,
      { args, stdout: out, stderr: err },
    );
  }
  return out;
}

// adb connect 一台主机/端口；连接失败通常 exit 0 且输出 cannot connect 文本，
// 原样返回由调用方展示；进程级硬失败返回 null
export function connectHost(host, { timeout = PROBE_TIMEOUT } = {}) {
  try {
    return adbRun(["connect", host], { timeout });
  } catch (err) {
    if (err instanceof AdbError && (err.stdout.trim() || err.stderr.trim()))
      return err.stdout || err.stderr;
    return null;
  }
}

// `adb devices -l` 输出解析为 [{serial, state}]（device/offline/unauthorized 三态都保留）
export function parseDevicesList(output) {
  const devices = [];
  for (const line of output.replace(/\r/g, "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (
      parts.length >= 2 &&
      ["device", "offline", "unauthorized"].includes(parts[1])
    ) {
      devices.push({ serial: parts[0], state: parts[1] });
    }
  }
  return devices;
}

// 设备列表；adb 缺失或不可用一律空数组（没设备不是错误）
export function listDevices({ timeout = PROBE_TIMEOUT } = {}) {
  if (!existsSync(ADB_PATH)) return [];
  try {
    return parseDevicesList(adbRun(["devices", "-l"], { timeout }));
  } catch {
    return [];
  }
}

// 设备身份 token 集：serialno 两个属性 + android_id；单条读取失败/空值/null
// 跳过该项（部分模拟器不提供某些属性），避免一条探测失败炸掉整体
export function collectIdentityTokens(serial, { timeout = PROBE_TIMEOUT } = {}) {
  const probes = [
    ["shell", "getprop", "ro.serialno"],
    ["shell", "getprop", "ro.boot.serialno"],
    ["shell", "settings", "get", "secure", "android_id"],
  ];
  const tokens = [];
  for (const args of probes) {
    let out = "";
    try {
      out = adbRun(args, { serial, timeout }).trim();
    } catch {
      continue;
    }
    if (!out || out === "null") continue;
    // android_id 只收十六进制形态，避免把错误提示文本当 token
    if (args.includes("android_id") && !/^[0-9a-fA-F]+$/.test(out)) continue;
    tokens.push(out);
  }
  return tokens;
}

// 设备型号；读取失败返回 null
export function deviceModel(serial, { timeout = PROBE_TIMEOUT } = {}) {
  try {
    const out = adbRun(["shell", "getprop", "ro.product.model"], {
      serial,
      timeout,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

// 一组端口选代表：serial 不含冒号的 USB 连接优先（更快更稳），同级按字典序
export function pickRepresentative(serials) {
  return [...serials].sort((a, b) =>
    a.includes(":") === b.includes(":")
      ? a.localeCompare(b)
      : a.includes(":")
        ? 1
        : -1,
  )[0];
}

// 按身份 token 归并端口（entries: [{serial, tokens}]）：共享任一 token 即同设备。
// 无 token 的端口：其余恰好只有一个已识别组时并入（模拟器部分端口不报身份属性），
// 否则保持自成一组（无法归属时不做猜测）。返回端口数组列表，组内保序
export function groupDevicesByTokens(entries) {
  const parent = new Map(entries.map((e) => [e.serial, e.serial]));
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    // 路径压缩：沿途节点全部直挂根
    while (parent.get(x) !== root) {
      const next = parent.get(x);
      parent.set(x, root);
      x = next;
    }
    return root;
  };
  const union = (a, b) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(rb, ra);
  };
  // token -> 持有它的端口；两端口共享 token 即连通
  const byToken = new Map();
  for (const e of entries) {
    for (const token of e.tokens) {
      if (!byToken.has(token)) byToken.set(token, e.serial);
      else union(byToken.get(token), e.serial);
    }
  }
  const groups = new Map();
  for (const e of entries) {
    const root = find(e.serial);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(e.serial);
  }
  const all = [...groups.values()];
  const hasToken = (s) =>
    entries.find((e) => e.serial === s).tokens.length > 0;
  const identified = all.filter((ports) => ports.some(hasToken));
  const blind = all.filter((ports) => ports.every((s) => !hasToken(s)));
  if (identified.length === 1 && blind.length) {
    identified[0].push(...blind.flat());
    return [identified[0]];
  }
  return [...identified, ...blind];
}

// 常见模拟器 adb 端口，含多实例步进：AVD/LDPlayer 5555+2N、MuMu 12 主实例 16384/7555 +
// 多实例 16384+32N、Nox 62001+24N、逍遥 21503+32N。
// 第三方模拟器不向 adb server 自动登记（AVD 例外），逐口 connect 一次即可连上
export const EMULATOR_PORTS = [
  5555, 5557, 5559, 7555, 16384, 16416, 16448, 62001, 62025, 62049, 21503, 21535,
];

// 逐口 connect 常见模拟器端口；连接登记持久留在 adb server 里，失败的端口只留
// offline 表项不影响后续。connect 本身 exit 0 带错误文本也无所谓，重查以列表为准。
// 同步串行版（CLI 交互路径用；死端口单口可达数秒，逐口累加）
export function scanEmulatorPorts({ timeout = PROBE_TIMEOUT } = {}) {
  for (const port of EMULATOR_PORTS) {
    connectHost(`127.0.0.1:${port}`, { timeout });
  }
}

// adb connect 单目标的 Promise 版：进程退出/出错即完成，超时兜底防僵尸连接
function connectHostAsync(host, { timeout = PROBE_TIMEOUT } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeout);
    const child = spawn(ADB_PATH, ["connect", host], { windowsHide: true });
    child.on("close", finish);
    child.on("error", finish);
  });
}

// 死端口预探：原生 TCP 握手判定端口可达（localhost 拒连即时返回），TCP 通了才值得
// 发 adb connect——adb 对拒连端口内部要等 ~2s 超时，预探把死端口代价压到毫秒级；
// 被防火墙丢弃的端口吃 probeTimeout 兜底
function tcpReachable(host, port, timeout) {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

// 并发逐口 connect（dev server 查询路径用）：TCP 预探过筛后只对可达口发 adb connect，
// 总耗时 = 最慢可达口的 connect + 预探兜底
export async function scanEmulatorPortsAsync({
  timeout = PROBE_TIMEOUT,
  probeTimeout = 500,
} = {}) {
  await Promise.all(
    EMULATOR_PORTS.map(async (port) => {
      if (await tcpReachable("127.0.0.1", port, probeTimeout))
        await connectHostAsync(`127.0.0.1:${port}`, { timeout });
    }),
  );
}

// 设备发现 + 身份去重全链：在线设备按物理设备归并为一条（含全部端口与型号），
// offline/unauthorized 原样保留。adb 缺失/不可用返回空数组
export function queryDevices({ timeout = PROBE_TIMEOUT } = {}) {
  const entries = listDevices({ timeout });
  const online = entries.filter((d) => d.state === "device");
  const tokened = online.map((d) => ({
    serial: d.serial,
    tokens: collectIdentityTokens(d.serial, { timeout }),
  }));
  const devices = groupDevicesByTokens(tokened).map((ports) => {
    const serial = pickRepresentative(ports);
    return { serial, state: "device", model: deviceModel(serial, { timeout }), ports };
  });
  for (const d of entries) {
    if (d.state !== "device")
      devices.push({ serial: d.serial, state: d.state, model: null, ports: [] });
  }
  return devices;
}

// CLI 侧 serial 解析：显式 serial 直接用（不校验存在性，交给后续 adb 报错）；
// scan 开启时设备列表为空先扫一轮常见模拟器端口再重查（模拟器不自动登记 adb server）；
// 单设备收敛为代表端口（--host 命中该设备任一端口时优先用 host）；多台不同设备
// 抛 AdbMultiDeviceError。返回 { serial, converged, others }
export function resolveSerial({
  serial = null,
  host = null,
  scan = false,
  timeout = PROBE_TIMEOUT,
} = {}) {
  if (serial) return { serial, converged: false, others: [] };
  let devices = queryDevices({ timeout }).filter((d) => d.state === "device");
  if (!devices.length && scan) {
    scanEmulatorPorts({ timeout });
    devices = queryDevices({ timeout }).filter((d) => d.state === "device");
  }
  if (!devices.length) {
    const states =
      listDevices({ timeout })
        .map((d) => `${d.serial}(${d.state})`)
        .join(", ") || "列表为空";
    throw new AdbError(
      `没有处于 device 状态的设备（${states}）；请先启动模拟器/连接设备，或用 --host 指定地址`,
    );
  }
  if (devices.length > 1) {
    const listing = devices
      .map((d) => `  ${d.serial}（${d.model ?? "未知型号"}）`)
      .join("\n");
    throw new AdbMultiDeviceError(`检测到多台不同设备，请用 --serial 指定其一:\n${listing}`, devices);
  }
  const [device] = devices;
  const { ports } = device;
  if (host && ports.includes(host))
    return {
      serial: host,
      converged: ports.length > 1,
      others: ports.filter((s) => s !== host),
    };
  const chosen = pickRepresentative(ports);
  return {
    serial: chosen,
    converged: ports.length > 1,
    others: ports.filter((s) => s !== chosen),
  };
}
