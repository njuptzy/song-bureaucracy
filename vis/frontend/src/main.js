/**
 * 前端应用启动入口：挂载根组件 `App.vue`、注入宣纸纹理 CSS 变量并初始化全局悬停提示。
 */
import { createApp } from "vue";
import App from "./App.vue";
import "./styles.css";
import paperUrl from "./assets/timeline/paper.png";
import { installHoverTips } from "./utils/hover_tip.js";
import { onLocaleChange, t } from "./text/dict.js";

const updateTitle = () => { document.title = t('app.title'); };
updateTitle();
onLocaleChange(updateTitle);
createApp(App).mount("#app");
// 原生 title 提示统一换成与纸纹对齐的悬停卡
installHoverTips({ paperUrl });
