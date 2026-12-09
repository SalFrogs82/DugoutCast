import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// In development the SPA talks to the server through this proxy, so the browser sees one origin (the session
// cookie is first-party and the server's CSRF Origin check sees the dev URL, which must be the server's APP_URL).
// In production the server's api process serves web/dist itself; there is no proxy.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.API_PROXY_TARGET || "http://localhost:3000";
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        // SSE (/api/games/{id}/events) goes through the same proxy; http-proxy streams it unbuffered.
        "/api": { target: apiTarget, changeOrigin: false },
        // With STORAGE_DRIVER=local the server signs media and upload URLs against APP_URL (this dev URL), so
        // /storage must reach the server too.
        "/storage": { target: apiTarget, changeOrigin: false },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: true,
      target: "es2023",
    },
  };
});
