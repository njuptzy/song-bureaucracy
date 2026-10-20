import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const buildId = process.env.SONG_BUILD_ID || Date.now().toString(36);

export default defineConfig({
  base: "./",
  plugins: [vue()],
  define: {
    __APP_BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        sansiEvolution: fileURLToPath(new URL("./sansi-evolution.html", import.meta.url)),
        sansiNested: fileURLToPath(new URL("./sansi-nested.html", import.meta.url)),
        sansiRibbon: fileURLToPath(new URL("./sansi-ribbon.html", import.meta.url)),
        sansiInstitutions: fileURLToPath(new URL("./sansi-institutions.html", import.meta.url)),
        sansiBranch: fileURLToPath(new URL("./sansi-branch.html", import.meta.url)),
        sansiSplitStreams: fileURLToPath(new URL("./sansi-splitstreams.html", import.meta.url)),
        overview: fileURLToPath(new URL("./overview.html", import.meta.url)),
        compositionLab: fileURLToPath(new URL("./composition-lab.html", import.meta.url)),
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8650",
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
