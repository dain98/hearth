import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Serves the receipt reader's language files from /ocr, where it looks them up by name. */
function receiptLanguages(): Plugin {
  const files = ["eng", "kor"].map((code) => ({
    name: `ocr/${code}.traineddata.gz`,
    read: () => readFileSync(new URL(`node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`, import.meta.url)),
  }));
  return {
    name: "receipt-languages",
    configureServer(server) {
      for (const f of files) server.middlewares.use(`/${f.name}`, (_, res) => { res.end(f.read()); });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: "asset", fileName: f.name, source: f.read() });
    },
  };
}

export default defineConfig({
  root: "src/web",
  plugins: [react(), receiptLanguages()],
  // Found up front so that the first scan in development doesn't reload the page.
  optimizeDeps: { include: ["tesseract.js"] },
  build: { outDir: "../../dist/web", emptyOutDir: true, license: { fileName: "licenses.md" } },
  server: { proxy: { "/api/": "http://localhost:4870" } },
});
