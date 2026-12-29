import { defineConfig } from "vite";

// PiSwing builds on its own (uses the parent folder's node_modules).
// Plain HTTP on purpose: PiTrac's web server is ws:// on the local network,
// and an https page can't open a ws:// socket.
export default defineConfig({
  root: __dirname,
  base: "./",
  server: { host: true, port: 5180 },
  preview: { host: true, port: 5180 },
  build: { outDir: "dist", emptyOutDir: true },
});
