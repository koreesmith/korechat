import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The Go server listens on 8080. In development Vite proxies the API,
// websocket and file routes to it, so the app behaves as it does behind nginx.
const backend = process.env.KC_BACKEND || "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": backend,
      "/avatars": backend,
      "/uploads": backend,
      "/ws": { target: backend, ws: true },
    },
  },
  build: { outDir: "dist", sourcemap: true },
});
