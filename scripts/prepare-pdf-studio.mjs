import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "public", "pdf-studio");
const assets = {
  "docx.js": "docx/dist/index.iife.js",
  "jszip.js": "jszip/dist/jszip.min.js",
  "lucide.js": "lucide/dist/umd/lucide.min.js",
  "ocr-worker.js": "tesseract.js/dist/worker.min.js",
  "ocr-worker.js.LICENSE.txt": "tesseract.js/dist/worker.min.js.LICENSE.txt",
  "pdf-lib.js": "pdf-lib/dist/pdf-lib.min.js",
  "pdf.mjs": "pdfjs-dist/build/pdf.min.mjs",
  "pdf.worker.mjs": "pdfjs-dist/build/pdf.worker.min.mjs",
  "pptx.js": "pptxgenjs/dist/pptxgen.bundle.js",
  "tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract.js": "tesseract.js/dist/tesseract.min.js",
  "tesseract.js.LICENSE.txt": "tesseract.js/dist/tesseract.min.js.LICENSE.txt",
};
await mkdir(output, { recursive: true });
await Promise.all(Object.entries(assets).map(([name, source]) =>
  copyFile(join(root, "node_modules", source), join(output, name))
));
