import { Capacitor } from "@capacitor/core";
import { createApp } from "vue";
import App from "./App.vue";
import { loadCatalog, loadModels } from "./catalog";
import { initManifest } from "./mobile/manifest.js";
import { fileStore } from "./mobile/fileStore.js";
import { installProbe } from "./mobile/shizuku.js";
import { startupUpdateCheck } from "./mobile/updater.js";
import "./style.css";

// App 宿主内暴露 M3 验收探针（chrome://inspect 控制台用，桌面 dev 不注入）
installProbe();

// 桌面 = dev server 端点（等清单到位再挂）；App = 启动即点火存量缓存清扫并立即挂载首屏，清单先秒读本地缓存再后台同步设备索引
if (Capacitor.isNativePlatform()) {
  fileStore.purgeStale();
  createApp(App).mount("#app");
  initManifest();
  startupUpdateCheck();
} else {
  Promise.all([loadModels(), loadCatalog()]).finally(() =>
    createApp(App).mount("#app"),
  );
}
