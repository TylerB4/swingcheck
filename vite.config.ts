import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

export default defineConfig({
  // Relative base so the build works under a GitHub Pages sub-path.
  base: "./",
  // Self-signed HTTPS so the phone camera works over the LAN during dev.
  plugins: [basicSsl()],
  server: { host: true },
  preview: { host: true },
});
