"""Verify PDF comparison downloads with synthetic scans and selectable text."""
import os
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

import fitz
from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
launch = {"proxy": {"server": proxy}} if proxy else {}
standalone = os.getenv("TOOLSHUB_STANDALONE") == "1"


def make_pdf(path, specifications):
    with fitz.open() as pdf:
        for kind, text in specifications:
            page = pdf.new_page(width=360, height=240)
            if kind == "scan":
                mock = Image.new("RGB", (720, 480), "white")
                ImageDraw.Draw(mock).text((40, 65), text, fill="black", stroke_width=1)
                with BytesIO() as encoded:
                    mock.save(encoded, format="PNG")
                    page.insert_image(page.rect, stream=encoded.getvalue())
                assert not page.get_text().strip()
            else:
                page.insert_text((42, 80), text, fontsize=24)
                if kind == "graphic":
                    page.draw_rect(fitz.Rect(70, 110, 260, 150), color=(1, 0, 0), fill=(1, 0, 0))
        pdf.save(path)


with TemporaryDirectory(prefix="toolshub-compare-") as directory, sync_playwright() as pw:
    work = Path(directory)
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                  args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    requests = []
    tab = browser.new_page(accept_downloads=True, viewport={"width": 390, "height": 844})
    tab.on("request", lambda request: requests.append(request))
    page = tab if standalone else tab.frame_locator('iframe[title="ToolsHub PDF Tools"]')

    def download_report(left, right):
        path = "/pdf-studio/index.html" if standalone else "/tools/pdf-tools"
        response = tab.goto(base + path + "?tool=compare-pdfs", wait_until="domcontentloaded")
        assert response and response.ok
        expect(page.locator("#title")).to_have_text("Compare PDFs", timeout=30000)
        expect(page.locator("#drop")).to_be_visible()
        page.locator("#pick").set_input_files([left, right])
        expect(page.locator("#filelist .filename")).to_have_count(2)
        expect(page.locator("#opts")).to_contain_text("Put the original first")
        page.locator("#go").click()
        link = page.locator("#out a")
        expect(link).to_be_visible(timeout=30000)
        with tab.expect_download() as event:
            link.click()
        downloaded = work / "comparison.txt"
        event.value.save_as(downloaded)
        return downloaded.read_text(encoding="utf-8")

    left_scan, right_scan = work / "original-scan.pdf", work / "revised-scan.pdf"
    make_pdf(left_scan, [("scan", "TOTAL 100")])
    make_pdf(right_scan, [("scan", "TOTAL 200")])
    report = download_report(left_scan, right_scan)
    assert "Extracted text only; images and layout were not compared." in report, report
    assert "OCR was not run" in report
    assert "Page 1 · Not compared: no extractable text in either page." in report
    assert "matches" not in report.lower()

    left, right = work / "original-mixed.pdf", work / "revised-mixed.pdf"
    make_pdf(left, [("scan", "100"), ("text", "TOTAL 100"), ("text", "SAME INVOICE"),
                    ("text", "LEFT SIDE"), ("scan", "EXTRA SCAN")])
    make_pdf(right, [("text", "RIGHT SIDE"), ("text", "TOTAL 200"), ("graphic", "SAME INVOICE"),
                     ("scan", "VISUAL ONLY")])
    report = download_report(left, right)
    expected = [
        "Page 1 · Not compared: no extractable text in the first PDF.\nExtracted text from the second PDF:\nRIGHT SIDE",
        "Page 2 · Extracted text changed\nLine 1\n− TOTAL 100\n+ TOTAL 200",
        "Page 3 · Extracted text matches",
        "Page 4 · Not compared: no extractable text in the second PDF.\nExtracted text from the first PDF:\nLEFT SIDE",
        "Page 5 · Page removed from second PDF\nNo extractable text on this page.",
    ]
    for status in expected:
        assert status in report, report
    reverse = download_report(right, left)
    assert "Page 5 · Page added in second PDF\nNo extractable text on this page." in reverse, reverse
    assert "− TOTAL 200\n+ TOTAL 100" in reverse, reverse
    assert not [r.url for r in requests if r.method not in {"GET", "HEAD"}], "Unexpected upload"
    assert not [r.url for r in requests if r.url.startswith("http") and urlparse(r.url).netloc != urlparse(base).netloc]
    print("PASS: scan-only, mixed coverage, changed/matching text, visual-only change and page counts; no uploads.", flush=True)
    browser.close()
