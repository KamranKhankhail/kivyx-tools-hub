# ToolsHub release checks

Use synthetic documents, never customer files. From a clean checkout on Node 22:

1. Run `npm ci` and `npm run build`. The prebuild step copies the pinned PDF and OCR dependencies into the public workspace. Do not deploy from a build that skipped this step.
2. Start the production build with `npm start`.
3. With Python packages `playwright`, `reportlab`, and `Pillow`, and system tools Poppler (`pdftotext`) and DejaVu Sans, run `TOOLSHUB_URL=http://127.0.0.1:3000 python tests/toolshub_smoke.py`. Use `playwright install chromium` or point `CHROMIUM_BINARY` to an existing Chromium.
4. Run the same smoke against the deployed canonical HTTPS host. Check `/pdf-studio/pdf.worker.mjs` is served as JavaScript and the English language model can be fetched from the same origin. Keep the preceding successful production deployment identified before merging, and redeploy it or revert the release commit if a production gate fails.

The suite checks core site routes, the directory search, each exposed PDF tool's dialog, merges, existing-text editing with independent extraction, real OCR on a raster image, and a narrow mobile viewport. This does not verify every valid input, every conversion engine, or native Safari. Text editing intentionally refuses unmatched text and is not secure redaction. Certificate signing, encryption and unlocked export are not exposed in this release.
