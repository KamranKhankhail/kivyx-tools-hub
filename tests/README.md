# ToolsHub release checks

Use synthetic documents, never customer files. From a clean checkout on Node 22:

1. Run `npm ci` and `npm run build`. The prebuild step copies the pinned PDF and OCR dependencies into the public workspace. Do not deploy from a build that skipped this step.
2. Start the production build with `npm start`.
3. With Python packages `playwright`, `reportlab`, and `Pillow`, and system tools Poppler (`pdftotext`) and DejaVu Sans, run `TOOLSHUB_URL=http://127.0.0.1:3000 python tests/toolshub_smoke.py`. Use `playwright install chromium` or point `CHROMIUM_BINARY` to an existing Chromium.
4. Run the same smoke against the deployed canonical HTTPS host. Check `/pdf-studio/pdf.worker.mjs` is served as JavaScript and the English language model can be fetched from the same origin. Keep the preceding successful production deployment identified before merging, and redeploy it or revert the release commit if a production gate fails.

The suite checks core site routes, the directory search, each exposed PDF tool's dialog, merges, existing-text editing with independent extraction, real OCR on a raster image, and a narrow mobile viewport. This does not verify every valid input, every conversion engine, or native Safari. Text editing intentionally refuses unmatched text and is not secure redaction. On HTTPS or localhost the workspace exposes 53 tools. Verify password protection, flattened export and detached certificate signing with temporary test credentials only. The signer checks that the RSA key matches the certificate. It does not validate trust, expiry or revocation or supply a trusted timestamp. Use an independent PDF reader and signature verifier before accepting outputs.

## Cross-device, theme and locale coverage

Run `TOOLSHUB_URL=http://127.0.0.1:3000 python tests/toolshub_experience.py` with Playwright Chromium, ReportLab and the dependencies above. Alternatively specify `BROWSER_ENGINE=firefox` or `BROWSER_ENGINE=webkit` after installing that engine. The matrix covers 320 px through desktop, portrait and landscape, OS light/dark, explicit theme persistence, English and Urdu directory layouts, and German numeric formatting in the PDF workspace. The directory is localized to English and Urdu; individual tool text and legacy utilities are still English. Record the actual engine and passing matrix before making compatibility claims. Real iOS Safari and Android touch, 200% browser zoom, full keyboard/screen reader flows, all legacy screen/theme combinations, and broader translated tool strings still require separate checks; Playwright device dimensions alone do not establish that coverage.


Run `node tests/pdf-security.mjs` to test encrypted PDFs with PDF.js. For signing checks, pass paths to a disposable self-signed RSA test certificate and matching unencrypted PKCS#8 PEM key, in that order. Never commit keys. Verify a downloaded synthetic signature separately with an independent CMS reader. Confirm a one-byte mutation fails verification. For Unlock PDF, test a wrong password, then check that a correct password produces an unencrypted image-only PDF with the same page count.

## Automated browser checks

`bash tests/run-browser-checks.sh` starts the already built app on loopback port 4141 and stops it even when a check fails. It tests directory search and PDF-tool links, keyboard activation, reload and Back navigation, and Urdu layout at 320, 390 and 1440 px in Chromium and WebKit. Both engines test OCR cancellation during delayed module/model startup and active recognition, clean retry and model-failure cleanup. Chromium also tests the PDF startup recovery notice with frame and module failures, late readiness without reload, English/Urdu directory recovery with the original catalogue search, exact storage conversion, clipboard behavior and synthetic image downloads verified with Pillow. The checks are not a deployment gate or a substitute for native Safari, manual PDF checks or a live production smoke test. QR and ASE independent decoder checks remain separate.
