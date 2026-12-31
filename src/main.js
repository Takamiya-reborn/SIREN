import { createApp } from "vue";
import App from "./App.vue";
import { loadCatalog, loadModels } from "./catalog";
import "./style.css";

// QoS 分级：清单（KB 级，决定舞台默认皮肤与侧栏回退清单）到位即挂载；
// 全量目录（600KB 级，只影响侧栏清单内容）转后台拉取，侧栏响应式填充，不挡首挂
loadModels().finally(() => {
  console.info(`[perf] 启动链就绪 ${Math.round(performance.now())}ms，开始挂载 App`);
  createApp(App).mount("#app");
  loadCatalog();
});
