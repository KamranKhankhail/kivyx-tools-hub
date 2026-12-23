import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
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
  "pdf.mjs": "pdfjs-dist/legacy/build/pdf.min.mjs",
  "pdf.worker.mjs": "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  "pptx.js": "pptxgenjs/dist/pptxgen.bundle.js",
  "tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract.js": "tesseract.js/dist/tesseract.min.js",
  "tesseract.js.LICENSE.txt": "tesseract.js/dist/tesseract.min.js.LICENSE.txt",
};
await mkdir(join(output, "languages"), { recursive: true });
await copyFile(join(root, "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"), join(output, "languages/eng.traineddata.gz"));
await Promise.all(Object.entries(assets).map(([name, source]) =>
  copyFile(join(root, "node_modules", source), join(output, name))
));

// Tesseract's createWorker resolves only after model initialization. Give its
// unchanged browser bundle a run-local Worker constructor so we can terminate
// the actual worker even during startup, without changing window.Worker.
const tesseract = await readFile(join(root, "node_modules/tesseract.js/dist/tesseract.min.js"), "utf8");
await writeFile(join(output, "tesseract-controlled.mjs"),
  "/* Tesseract.js license: tesseract.js.LICENSE.txt */\n" +
  "export function createTesseract(Worker) {\nconst module = { exports: {} };\nconst exports = module.exports;\n" +
  tesseract.replace(/\n\/\/# sourceMappingURL=.*$/, "") +
  "\nreturn module.exports;\n}\n"
);
