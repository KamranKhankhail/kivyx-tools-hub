"""Stop real OCR during model startup and active recognition, then retry."""
import os
import re
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
launch = {}
engine = os.getenv("TOOLSHUB_BROWSER_ENGINE", "chromium")
if engine == "chromium" and (binary := os.getenv("CHROMIUM_BINARY")):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if engine == "webkit" and (binary := os.getenv("WEBKIT_BINARY")):
    launch["executable_path"] = binary
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

# Observe only worker lifecycle and message action/status, never input contents.
# Keep the underlying native worker and all communication unchanged.
observe = """
window.__ocrWorkers = [];
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(url, ...args) {
    super(url, ...args);
    if (!String(url).includes('/ocr-worker.js')) return;
    this.ocrLog = {actions: [], recognitionProgress: 0, recognized: 0, terminated: 0};
    window.__ocrWorkers.push(this.ocrLog);
    this.addEventListener('message', ({data}) => {
      if (data?.action === 'recognize') {
        if (data.status === 'progress') this.ocrLog.recognitionProgress++;
        if (data.status === 'resolve') this.ocrLog.recognized++;
      }
    });
  }
  postMessage(message, ...args) {
    if (this.ocrLog && message?.action) this.ocrLog.actions.push(message.action);
    return super.postMessage(message, ...args);
  }
  terminate() {
    if (this.ocrLog) this.ocrLog.terminated++;
    return super.terminate();
  }
};
"""

def assert_stopped(frame, actual, index, start):
    expect(frame.locator("#status")).to_have_text("OCR stopped. No output created. You can start again.", timeout=5000)
    expect(frame.locator("#stopOcr")).to_be_hidden()
    expect(frame.locator("#percent")).to_be_hidden()
    expect(frame.locator("#go")).to_be_enabled()
    expect(frame.locator("#go")).to_be_focused()
    expect(frame.locator("#close")).to_be_enabled()
    expect(frame.locator("#modal")).to_be_visible()
    expect(frame.locator("#out a")).to_have_count(0)
    if index is None:
        assert actual.evaluate("window.__ocrWorkers.length") == 0
        print(f"Stopped OCR before worker creation in {time.perf_counter()-start:.3f}s", flush=True)
        return
    observed = actual.evaluate(f"window.__ocrWorkers[{index}]")
    assert observed["terminated"] >= 1, observed
    print(f"Stopped OCR run {index+1} in {time.perf_counter()-start:.3f}s; native worker terminated", flush=True)
    return observed

with TemporaryDirectory(prefix="toolshub-ocr-cancel-") as tmp, sync_playwright() as pw:
    # Pillow 12.2 loads the PDF plugin before its internally used JPEG encoder.
    Image.init()
    font = ImageFont.truetype("DejaVuSans.ttf", 38)
    images = []
    for i in range(3):
        im = Image.new("RGB", (1500, 2100), "white")
        draw = ImageDraw.Draw(im)
        for j in range(32 if i == 0 else 4):
            draw.text((50, 40+55*j), f"PAGE {i+1} LINE {j+1} TOOLS HUB OCR TEST", font=font, fill="black")
        images.append(im)
    pdf = Path(tmp) / "scan.pdf"
    images[0].save(pdf, save_all=True, append_images=images[1:])

    browser = getattr(pw, engine).launch(**launch)
    page = browser.new_page(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True,
                            color_scheme="dark", accept_downloads=True)
    page.add_init_script(observe)
    errors, uploads, held, module_held = [], [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: uploads.append(request.url) if request.method in ("POST","PUT","PATCH") else None)
    page.route("**/eng.traineddata.gz", lambda route: held.append(route))
    page.route("**/tesseract-controlled.mjs", lambda route: module_held.append(route))
    assert page.goto(base+"/tools/pdf-tools?tool=ocr-pdf", wait_until="networkidle").ok
    frame = page.frame_locator("iframe")
    expect(frame.locator("#title")).to_have_text("OCR PDF")
    expect(frame.locator("#modal")).to_be_visible()
    # Wait for the parent to confirm positive iframe readiness before
    # selecting a file; an unhydrated Next route may still be navigating.
    expect(page.locator(".th-pdf-startup")).to_have_count(0)
    actual = page.frames[1]
    frame.locator("#pick").set_input_files(pdf)
    go, stop = frame.locator("#go"), frame.locator("#stopOcr")
    expect(stop).to_be_hidden()
    expect(frame.locator("#modal")).to_have_class(re.compile(r"\bloaded\b"))
    expect(go).to_be_visible()
    expect(go).to_be_enabled()
    go.tap()
    expect(stop).to_be_visible()
    expect(stop).to_be_focused()
    for _ in range(200):
        if module_held:
            break
        page.wait_for_timeout(100)
    assert module_held, "Expected a deliberately held engine module"
    start = time.perf_counter()
    stop.tap()
    assert_stopped(frame, actual, None, start)

    # Retry even before the old module request returns. Only the new job may
    # start an OCR worker when the shared dynamic import eventually resolves.
    go.tap()
    expect(stop).to_be_focused()
    for route in module_held:
        route.continue_()
    page.unroute("**/tesseract-controlled.mjs")
    for _ in range(200):
        if held:
            break
        page.wait_for_timeout(100)
    assert held, "Expected a deliberately held language model response"
    actual.wait_for_function("window.__ocrWorkers.length === 1")
    assert actual.evaluate("window.__ocrWorkers[0].actions.includes('loadLanguage')")
    assert not actual.evaluate("window.__ocrWorkers[0].actions.includes('recognize')")
    assert stop.bounding_box()["height"] >= 44
    start = time.perf_counter()
    stop.tap()
    first = assert_stopped(frame, actual, 0, start)
    # Allow the original held response to finish (or be cancelled by termination).
    for route in held:
        try:
            route.continue_()
        except Exception:
            pass
    page.unroute("**/eng.traineddata.gz")
    page.wait_for_timeout(300)
    assert actual.evaluate("window.__ocrWorkers[0]") == first
    expect(frame.locator("#out a")).to_have_count(0)

    # Immediate retry same original. Wait for actual recognition progress from
    # Tesseract (not merely loading or a scheduled call), then stop by keyboard.
    go.tap()
    expect(stop).to_be_focused()
    actual.wait_for_function("window.__ocrWorkers[1]?.recognitionProgress > 0", timeout=60000)
    assert actual.evaluate("window.__ocrWorkers[1].recognized") == 0
    start = time.perf_counter()
    page.keyboard.press("Escape")
    second = assert_stopped(frame, actual, 1, start)
    assert second["actions"].count("recognize") == 1
    page.wait_for_timeout(300)
    assert actual.evaluate("window.__ocrWorkers[1]") == second
    expect(frame.locator("#out a")).to_have_count(0)

    # A fresh job on the original must produce only the selected page.
    frame.locator("#range").fill("2")
    go.tap()
    expect(frame.locator("#status")).to_have_text("Ready.", timeout=85000)
    with page.expect_download(timeout=10000) as download:
        frame.locator("#out a").click()
    result = Path(tmp) / "ocr.txt"
    download.value.save_as(result)
    output = result.read_text()
    assert "PAGE 2 LINE 1 TOOLS HUB OCR TEST" in output, output
    assert "PAGE 1" not in output and "PAGE 3" not in output, output
    expect(stop).to_be_hidden()
    expect(frame.locator("#status")).to_have_text("Ready.")
    assert actual.evaluate("window.__ocrWorkers.map(w => w.terminated >= 1)") == [True, True, True]

    # A new job supersedes the previous result immediately; a failed model
    # request must not leave the older successful download or a live worker.
    page.route("**/eng.traineddata.gz", lambda route: route.fulfill(status=503, body="Synthetic model failure"))
    go.tap()
    expect(frame.locator("#out a")).to_have_count(0)
    expect(frame.locator("#status")).to_contain_text("Could not load or run the OCR engine", timeout=60000)
    expect(go).to_be_enabled()
    expect(stop).to_be_hidden()
    expect(frame.locator("#out a")).to_have_count(0)
    assert actual.evaluate("window.__ocrWorkers.map(w => w.terminated >= 1)") == [True, True, True, True]
    assert actual.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    assert not errors, errors
    assert not uploads, uploads
    print("PASS delayed module and model stop, active keyboard stop, clean retry, failure cleanup, no stale output or uploads", flush=True)
    browser.close()
