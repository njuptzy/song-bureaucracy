import { createApp } from "vue";
import App from "./App.vue";
import "./styles.css";
import "./styles/evolution.css";
import paperUrl from "./assets/latest-timeline/paper.png";
import { installHoverTips } from "./utils/hover_tip.js";
import { installFontDebug } from "./utils/font_debug.js";

createApp(App).mount("#app");
// 原生 title 提示统一换成与纸纹对齐的悬停卡
installHoverTips({ paperUrl });
installFontDebug();
