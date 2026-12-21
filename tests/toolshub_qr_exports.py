"""Check real QR download bytes and decode with ZXing; fixtures are synthetic."""
import io
import os
import re
from xml.etree import ElementTree

import cairosvg
import zxingcpp
from PIL import Image
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

samples = ["QR1", "https://example.test/" + "dense-qrcode-1234567890/" * 14, "Urdu اردو · 日本語 · 👋"]

def check_file(download, kind, expected, logo=False):
    assert download.suggested_filename == "qrcode." + kind
    data = download.path().read_bytes()
    if kind == "svg":
        root = ElementTree.fromstring(data)
        assert root.tag.endswith("}svg")
        assert root.attrib["width"] == root.attrib["height"] == "1200"
        if logo:
            assert b"data:image/png;base64," in data
        data = cairosvg.svg2png(bytestring=data)
    with Image.open(io.BytesIO(data)) as img:
        assert img.format == ("JPEG" if kind == "jpg" else "PNG")
        assert img.size == (1200, 1200)
        pixels = img.convert("RGB")
        result = zxingcpp.read_barcode(pixels, formats=zxingcpp.BarcodeFormat.QRCode)
        assert result and result.bytes == expected.encode("utf-8"), (kind, result and result.bytes)
        mask = pixels.convert("L").point(lambda val: 255 if val < 75 else 0)
        l, t, r, b = mask.getbbox()
        right_finder = l
        while right_finder < r and mask.getpixel((right_finder, t+2)):
            right_finder += 1
        module = (right_finder-l)/7
        assert module >= 3 and min(l, t, 1200-r, 1200-b) >= 4*module-1, (kind, module, (l,t,r,b))
        if expected == "QR1":
            smaller = pixels.resize((300, 300), resample=Image.Resampling.NEAREST)
            assert zxingcpp.read_barcode(smaller).bytes == b"QR1"

with sync_playwright() as p:
    browser = p.chromium.launch(**launch)
    for width, theme, locale in [(320, "light", "en-US"), (390, "dark", "de-DE"), (1440, "light", "ar-EG")]:
        ctx = browser.new_context(viewport={"width": width, "height": 1000}, color_scheme=theme,
                                  locale=locale, accept_downloads=True)
        page = ctx.new_page()
        errors, downloads, uploads = [], [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("download", lambda d: downloads.append(d.suggested_filename))
        page.on("request", lambda r: uploads.append(r.url) if r.method in {"POST", "PUT", "PATCH"} else None)
        assert page.goto(base + "/tools/qr-code-generator").ok
        buttons = {f: page.get_by_role("button", name=f"Download {f.upper()}", exact=True) for f in ("jpg","png","svg")}
        for button in buttons.values():
            expect(button).to_be_disabled()
        expect(page.get_by_text("Generate a QR code to see your preview.")).to_be_visible()

        text_tab = page.get_by_role("button").filter(has_text=re.compile("^TEXT$"))
        for _ in range(12):
            if text_tab.is_visible():
                break
            page.get_by_text("Select QR Code Type", exact=True).click()
            page.wait_for_timeout(250)
        text_tab.click()
        value = page.locator("textarea:visible").first
        generate = page.get_by_role("button", name="Generate QR code", exact=True)

        def export(kind, payload, logo=False):
            with page.expect_download() as event:
                buttons[kind].click()
            expect(page.get_by_text(kind.upper() + " download started.", exact=True)).to_be_visible()
            check_file(event.value, kind, payload, logo)

        for payload in samples:
            value.fill(payload)
            for button in buttons.values():
                expect(button).to_be_disabled()
            generate.click()
            expect(buttons["png"]).to_be_enabled()
            for kind in buttons:
                export(kind, payload)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), width

        if width == 390:
            page.get_by_role("button", name="Logo", exact=True).click()
            buf = io.BytesIO()
            Image.new("RGB", (30, 30), (10, 75, 210)).save(buf, "PNG")
            page.locator('input[type=file]').set_input_files({"name":"qa-logo.png", "mimeType":"image/png",
                                                               "buffer":buf.getvalue()})
            expect(page.get_by_text("qa-logo.png", exact=True)).to_be_visible()
            for kind in buttons:
                export(kind, samples[-1], logo=True)

        before = len(downloads)
        page.evaluate("""() => {
            window.qaToBlob = HTMLCanvasElement.prototype.toBlob;
            HTMLCanvasElement.prototype.toBlob = function(cb, type, quality) {
                setTimeout(() => cb(null), 100);
            };
        }""")
        buttons["png"].click()
        expect(page.get_by_text("Could not download PNG.", exact=False)).to_be_visible()
        assert len(downloads) == before
        page.evaluate("""() => {
            HTMLCanvasElement.prototype.toBlob = function(cb, type, quality) {
                window.qaToBlob.call(this, blob => setTimeout(() => cb(blob), 750), type, quality);
            };
        }""")
        buttons["png"].click()
        value.fill("Unsaved replacement value")
        expect(page.get_by_text("Data changed. Generate a new QR code to download.", exact=True)).to_be_visible()
        page.wait_for_timeout(1200)
        assert len(downloads) == before
        expect(buttons["png"]).to_be_disabled()
        page.evaluate("() => { HTMLCanvasElement.prototype.toBlob = window.qaToBlob; }")
        generate.click()
        export("png", "Unsaved replacement value")
        assert not errors and not uploads, (errors, uploads)
        ctx.close()
        print(f"PASS {width}px {theme} {locale}: all exports, margins, Unicode, stale/failure/retry", flush=True)
