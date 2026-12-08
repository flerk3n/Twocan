/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { pagesHeadersFile, securityHeaders } from "./security-headers.ts";

function pagesHeaders(headers: Record<string, string>): Plugin {
  return {
    name: "twocan:pages-headers",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: pagesHeadersFile(headers) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const headers = securityHeaders(env.VITE_SIGNAL_URL);

  return {
    plugins: [
      tanstackRouter({ target: "react", autoCodeSplitting: true }),
      react(),
      tailwindcss(),
      pagesHeaders(headers),
    ],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true, headers },
    build: { target: "chrome120", sourcemap: true },
    test: { environment: "node", include: ["src/**/*.test.ts"] },
  };
});
