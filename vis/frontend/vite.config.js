import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const buildId = process.env.SONG_BUILD_ID || Date.now().toString(36);
const apiOrigin =
  process.env.SONG_ORIGIN || `http://127.0.0.1:${process.env.SONG_PORT || "8150"}`;

export default defineConfig({
  base: "./",
  plugins: [vue()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    target: ["es2022", "chrome107", "firefox115", "safari16"],
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        institutionEvolution: fileURLToPath(
          new URL("./institution-evolution/evolution.html", import.meta.url),
        ),
      },
    },
  },
  server: {
    proxy: {
      "/api": apiOrigin,
      "/data": apiOrigin,
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
