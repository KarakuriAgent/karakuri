import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// 開発時は API と認証を karakuri サーバーへ転送する（Host はそのまま = localhost:5173）
// KARAKURI_PUBLIC_URL に http://localhost:5173 を含めておくこと
const target = process.env.KARAKURI_API ?? "http://127.0.0.1:8670";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/v1": { target, changeOrigin: false, ws: true },
      "/auth": { target, changeOrigin: false },
      "/oauth": { target, changeOrigin: false },
    },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
