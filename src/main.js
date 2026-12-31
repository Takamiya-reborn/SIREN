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

// App = 启动即点火存量缓存清扫并立即挂载首屏，清单先秒读本地缓存再后台同步设备索引
if (Capacitor.isNativePlatform()) {
  fileStore.purgeStale();
  createApp(App).mount("#app");
  initManifest();
  startupUpdateCheck();
} else {
  // QoS 分级：清单（KB 级，决定舞台默认皮肤与侧栏回退清单）到位即挂载；
  // 全量目录（600KB 级，只影响侧栏清单内容）转后台拉取，侧栏响应式填充，不挡首挂
  loadModels().finally(() => {
    console.info(`[perf] 启动链就绪 ${Math.round(performance.now())}ms，开始挂载 App`);
    createApp(App).mount("#app");
    loadCatalog();
  });
}
