import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Builds dist/sw.js from pwa/sw.template.js with the list of files to precache (hashed JS/CSS,
// latin fonts, the app shell and icons). The version changes whenever any output file changes.
function serviceWorker() {
  return {
    name: "vorzex-sw",
    apply: "build",
    generateBundle(_, bundle) {
      const files = Object.keys(bundle).filter((f) =>
        /\.(js|css)$/.test(f) || (/\.woff2$/.test(f) && /latin-(wght|standard)-normal/.test(f) && !/ext/.test(f)));
      const precache = ["/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/emblem-96.webp",
        "/icons/favicon-32.png", ...files.map((f) => `/${f}`)];
      const version = createHash("sha256").update(precache.join("|")).digest("hex").slice(0, 12);
      const source = readFileSync("pwa/sw.template.js", "utf8")
        .replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(precache, null, 1));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8000" } },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("recharts") || id.includes("d3-")) return "charts";
          if (id.includes("@xyflow")) return "flow";
          if (id.includes("node_modules")) return "vendor";
        },
      },
    },
  },
  test: { environment: "jsdom", globals: true, setupFiles: "./src/test-setup.js" },
});
