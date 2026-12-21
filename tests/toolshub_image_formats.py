"""Validate browser downloads independently with Pillow; use synthetic images only."""
import io
import os

from PIL import Image
from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
route = "/tools/image-format-converter"
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

def fixture(name, color, size=(16, 12)):
    data = io.BytesIO()
    Image.new("RGBA", size, color).save(data, "PNG")
    return {"name": name, "mimeType": "image/png", "buffer": data.getvalue()}

first = fixture("synthetic.sample.png", (20, 100, 200, 100))
second = fixture("second.png", (255, 0, 0, 255), (10, 8))

def select_first_image(page):
    picker = page.get_by_label("Output Format")
    for _ in range(5):
        if picker.is_visible():
            return
        page.locator('input[type="file"]').first.set_input_files(first)
        try:
            picker.wait_for(state="visible", timeout=2000)
            return
        except PlaywrightTimeout:
            continue
    raise AssertionError("File chooser did not open the converter")

with sync_playwright() as p:
    browser = p.chromium.launch(**launch)
    for width, theme, locale in [(320, "light", "en-US"), (390, "dark", "de-DE"),
                                  (1440, "light", "ar-EG")]:
        ctx = browser.new_context(viewport={"width": width, "height": 900},
                                  locale=locale, color_scheme=theme, accept_downloads=True)
        page = ctx.new_page()
        errors, uploads, workers = [], [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda req: uploads.append(req.url) if req.method in {"POST", "PUT", "PATCH"} else (
            workers.append(req.url) if req.url.endswith("/static/gif.worker.js") else None))
        assert page.goto(base + route).ok
        picker = page.get_by_label("Output Format")
        chooser = page.locator('input[type="file"]').first
        select_first_image(page)
        expect(picker).to_have_value("PNG")
        assert picker.locator("option").all_text_contents() == ["PNG", "JPEG", "WebP", "GIF"]
        expect(page.get_by_text("Each input contributes one still frame.", exact=False)).to_be_visible()
        convert = page.get_by_role("button", name="Convert", exact=True)
        download_all = page.get_by_role("button", name="Download All", exact=True)
        for kind in ("PNG", "JPEG", "WebP", "GIF"):
            picker.select_option(kind)
            expect(download_all).to_have_count(0)
            convert.click()
            with page.expect_download() as event:
                page.get_by_role("button", name="Download synthetic.sample." + kind.lower(), exact=True).click()
            download = event.value
            assert download.suggested_filename == "synthetic.sample." + kind.lower()
            with Image.open(download.path()) as output:
                assert output.format == kind.upper() and output.size == (16, 12) and getattr(output, 'n_frames', 1) == 1
                rgba = output.convert("RGBA").getpixel((5, 5))
                if kind in ("PNG", "WebP"):
                    assert rgba[3] == 100 and abs(rgba[0] - 20) <= 18, (kind, rgba)
                else:
                    assert rgba[3] == 255 and rgba[0] > 145, (kind, rgba)
        chooser.set_input_files(second)
        expect(page.get_by_text("second.png", exact=True)).to_be_visible()
        toggle = page.get_by_label("Merge into one GIF")
        toggle.check()
        page.get_by_label("Frame Delay (ms)").fill("150")
        convert.click()
        with page.expect_download() as event:
            download_all.click()
        merged = event.value
        assert merged.suggested_filename == "merged_animation.gif"
        with Image.open(merged.path()) as output:
            assert output.format == "GIF" and output.size == (16, 12) and output.n_frames == 2
            assert output.info.get("duration") == 150 and output.info.get("loop") == 0
            a = output.convert("RGB").getpixel((8, 6))
            output.seek(1)
            assert output.info.get("duration") == 150
            b = output.convert("RGB").getpixel((8, 6))
            assert a[2] > a[0] and b[0] >= 245 and b[1:] == (0, 0), (a, b)
        page.get_by_label("Frame Delay (ms)").fill("200")
        expect(download_all).to_have_count(0)
        picker.select_option("WebP")
        # Simulate the standards-defined behavior of browsers without a WebP encoder.
        page.evaluate("""() => {
            const original = HTMLCanvasElement.prototype.toBlob;
            HTMLCanvasElement.prototype.toBlob = function(cb, type, q) {
                return original.call(this, cb, type === "image/webp" ? "image/png" : type, q);
            };
        }""")
        convert.click()
        expect(page.get_by_role("alert").filter(has_text="Conversion failed")).to_contain_text("cannot export WebP")
        expect(page.get_by_role("button", name="Download synthetic.sample.webp", exact=True)).to_have_count(0)
        expect(download_all).to_have_count(0)
        picker.select_option("PNG")
        convert.click()
        expect(download_all).to_be_visible()
        expect(page.get_by_role("alert").filter(has_text="Conversion failed")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), width
        assert workers and not uploads and not errors, (workers, uploads, errors)
        ctx.close()
        print(f"PASS {width}px {theme} {locale}: real PNG/JPEG/WebP/GIF, animation, fallback and no upload", flush=True)

    # A failed worker must not leave Convert stuck or make a fake download.
    page = browser.new_page(accept_downloads=True)
    page.route("**/static/gif.worker.js", lambda intercepted: intercepted.abort())
    assert page.goto(base + route).ok
    select_first_image(page)
    page.get_by_label("Output Format").select_option("GIF")
    page.get_by_role("button", name="Convert", exact=True).click()
    expect(page.get_by_role("alert").filter(has_text="Conversion failed")).to_contain_text("GIF encoding could not start", timeout=10000)
    expect(page.get_by_role("button", name="Convert", exact=True)).to_be_enabled()
    assert page.get_by_role("button", name="Download synthetic.sample.gif", exact=True).count() == 0
    print("PASS GIF worker failure recovers with no false download", flush=True)
