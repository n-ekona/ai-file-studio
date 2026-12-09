import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Renderer-only config. Electron loads http://127.0.0.1:5173 in dev and
// dist/index.html in production. base:"./" keeps asset paths relative so the
// packaged app works from a file:// style origin.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, strictPort: false },
  build: { outDir: "dist", emptyOutDir: true, target: "chrome128" },
});
