// adb Connect 连接层纯逻辑单测：devices -l 输出解析、多端口身份去重、代表端口选取、
// serial 解析显式分支。全部合成数据，不依赖真 adb 与设备。
import { suite } from "../helpers/suite.mjs";
import {
  groupDevicesByTokens,
  parseDevicesList,
  pickRepresentative,
  resolveSerial,
} from "../../adb/connect.js";

const { eq, section, finish } = suite("adb Connect");

section("parseDevicesList");
const SAMPLE = [
  "* daemon not running; starting now at tcp:5037",
  "* daemon started successfully",
  "List of devices attached",
  "emulator-5554   device product:xyz model:MuMu_12 device:xyz transport_id:1",
  "127.0.0.1:7555  device product:xyz model:MuMu_12 device:xyz transport_id:2",
  "127.0.0.1:62001 offline",
  "ABC123 unauthorized usb:1-1",
  "",
].join("\n");
eq("解析在线/offline/unauthorized 三态", parseDevicesList(SAMPLE), [
  { serial: "emulator-5554", state: "device" },
  { serial: "127.0.0.1:7555", state: "device" },
  { serial: "127.0.0.1:62001", state: "offline" },
  { serial: "ABC123", state: "unauthorized" },
]);
eq("空列表输入", parseDevicesList("List of devices attached\n\n"), []);

section("pickRepresentative");
eq("USB（无冒号）优先于 TCP", pickRepresentative(["127.0.0.1:5555", "ABC123"]), "ABC123");
eq("同为 TCP 取字典序最小", pickRepresentative(["127.0.0.1:7555", "127.0.0.1:16384"]), "127.0.0.1:16384");
eq("单端口直取", pickRepresentative(["127.0.0.1:62001"]), "127.0.0.1:62001");

section("groupDevicesByTokens");
// 常规：两端口共享 serialno，归并为一组
eq(
  "同设备多端口（共享 serialno）归并一组",
  groupDevicesByTokens([
    { serial: "127.0.0.1:16384", tokens: ["SN1"] },
    { serial: "127.0.0.1:7555", tokens: ["SN1", "AID1"] },
  ]),
  [["127.0.0.1:16384", "127.0.0.1:7555"]],
);
// 误报修复场景：一端口只有 android_id，另一端口全部属性缺失（null/读取失败）
eq(
  "单侧有身份 token 的端口并入唯一已识别组",
  groupDevicesByTokens([
    { serial: "127.0.0.1:16384", tokens: ["AID1"] },
    { serial: "127.0.0.1:7555", tokens: [] },
  ]),
  [["127.0.0.1:16384", "127.0.0.1:7555"]],
);
// 两台真实设备：token 不相交，各自成组
eq(
  "token 不相交的两台设备保持两组",
  groupDevicesByTokens([
    { serial: "ABC123", tokens: ["SN1"] },
    { serial: "DEF456", tokens: ["SN2"] },
  ]),
  [["ABC123"], ["DEF456"]],
);
// 全部端口无 token：无法归属，不做猜测，各自成组
eq(
  "全部无 token 的端口各自成组",
  groupDevicesByTokens([
    { serial: "127.0.0.1:5555", tokens: [] },
    { serial: "127.0.0.1:5557", tokens: [] },
  ]),
  [["127.0.0.1:5555"], ["127.0.0.1:5557"]],
);
// 两台已识别设备 + 一台无 token：无 token 端口无法归属，自成一组
eq(
  "多已识别组时无 token 端口自成一组",
  groupDevicesByTokens([
    { serial: "A", tokens: ["SN1"] },
    { serial: "B", tokens: ["SN2"] },
    { serial: "C", tokens: [] },
  ]),
  [["A"], ["B"], ["C"]],
);
// 链式共享：A-SN1、B-SN1+SN2、C-SN2 三端口实为一台（中转归并）
eq(
  "链式 token 共享归并为单组",
  groupDevicesByTokens([
    { serial: "A", tokens: ["SN1"] },
    { serial: "B", tokens: ["SN1", "SN2"] },
    { serial: "C", tokens: ["SN2"] },
  ]),
  [["A", "B", "C"]],
);
// 同一 token 出现在两端口即连通，与出现次序无关
eq(
  "token 持有者次序无关",
  groupDevicesByTokens([
    { serial: "X", tokens: ["AID9"] },
    { serial: "Y", tokens: ["SN7"] },
    { serial: "Z", tokens: ["SN7", "AID9"] },
  ]),
  [["X", "Y", "Z"]],
);

section("resolveSerial 显式分支");
eq(
  "显式 serial 直接采用不探测",
  resolveSerial({ serial: "127.0.0.1:16384" }),
  { serial: "127.0.0.1:16384", converged: false, others: [] },
);

finish();
