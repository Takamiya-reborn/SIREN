import { Capacitor } from "@capacitor/core";
import { createApp } from "vue";
import App from "./App.vue";
import { loadCatalog, loadModels } from "./catalog";
import { initManifest } from "./mobile/manifest.js";
import { fileStore } from "./mobile/fileStore.js";
import { installProbe } from "./mobile/shizuku.js";
import "./style.css";

// App 宿主内暴露 M3 验收探针（chrome://inspect 控制台用，桌面 dev 不注入）
installProbe();

// 启动即点火存量缓存清扫（schema 版本不符/无 meta 目录整删），不阻塞首帧；
// hydrate 前会等它收尾，提取写盘不会与清扫同目录赛跑
if (Capacitor.isNativePlatform()) fileStore.purgeStale();

// 清单与目录都到位后再挂载，避免首帧空列表；失败也照常挂载（空清单 + 控制台报错）
// 桌面 = dev server 端点；App = 设备 bundle + 设备侧生成目录（manifest.js）
const ready = Capacitor.isNativePlatform()
  ? initManifest()
  : Promise.all([loadModels(), loadCatalog()]);
ready.finally(() => createApp(App).mount("#app"));
