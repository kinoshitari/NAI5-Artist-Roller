import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { handleProxyFetch, handleApiProxy } from "./scripts/fetch-proxy.mjs";

const appVersion = String(
  JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version || "0.0.0",
);

const nai5ProxyPlugin = () => ({
  name: "nai5-fetch-proxy",
  configurePreviewServer: installMiddleware,
  configureServer: installMiddleware,
});
function installMiddleware(server: {
  middlewares: {
    use: (fn: (req: any, res: any, next: () => void) => void) => void;
  };
}) {
  server.middlewares.use((req, res, next) => {
    if (req.url === "/__nai5_api_proxy") {
      void handleApiProxy(req, res);
      return;
    }
    if (req.url?.startsWith("/__nai5_fetch")) {
      void handleProxyFetch(req, res);
      return;
    }
    next();
  });
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "pwa" ? [] : [nai5ProxyPlugin()])],
  base: "./",
  define:
    mode === "test"
      ? {}
      : {
          __NAI5_BROWSER_ONLY__: JSON.stringify(mode === "pwa"),
          __NAI5_PWA__: JSON.stringify(mode === "pwa"),
          __NAI5_APP_VERSION__: JSON.stringify(appVersion),
        },
  build: {
    target: ["safari15.4", "chrome100"],
    outDir: mode === "pwa" ? "dist-pwa" : "dist",
  },
  server: { strictPort: true },
}));
