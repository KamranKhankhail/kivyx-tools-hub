"""Check real direct-PDF downloads at phone and desktop widths."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
WIDTHS = [int(value) for value in os.getenv("TOOLSHUB_TEST_WIDTHS", "320,390,1440").split(",")]
PROXY = os.getenv("TOOLSHUB_BROWSER_PROXY")


def fixture(path, lines):
    with fitz.open() as pdf:
        for line in lines:
            pdf.new_page(width=360, height=240).insert_text((30, 50), line, fontsize=20)
        pdf.save(path)


def download(tab, button, target):
    expect(button).to_be_enabled(timeout=30000)
    with tab.expect_download(timeout=30000) as event:
        button.click()
    event.value.save_as(target)
    return fitz.open(target)


def reflow(tab, width):
    assert tab.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), (tab.url, width)
    if width >= 1200:
        return
    toolbar = tab.locator(".th-legacy-pdf-toolbar")
    assert toolbar.evaluate("(node) => node.scrollWidth <= node.clientWidth + 1"), (tab.url, width, "toolbar")
    if toolbar.locator(".th-legacy-pdf-primary").count():
        box = toolbar.locator(".th-legacy-pdf-primary").bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= width + 1, (tab.url, width, box)


with TemporaryDirectory(prefix="toolshub-legacy-pdf-") as directory, sync_playwright() as pw:
    work = Path(directory)
    source, left, right = [work / name for name in ("sequence.pdf", "first.pdf", "second.pdf")]
    fixture(source, ["FIRST PAGE", "MIDDLE PAGE", "LAST PAGE"])
    fixture(left, ["MERGE FIRST"])
    fixture(right, ["MERGE SECOND"])
    launch = {"proxy": {"server": PROXY, "bypass": "127.0.0.1,localhost"}} if PROXY else {}
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                  args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    for width in WIDTHS:
        context = browser.new_context(accept_downloads=True, viewport={"width": width, "height": 760})
        tab = context.new_page()
        uploads = []
        context.on("request", lambda req: uploads.append(req.method) if req.method not in {"GET", "HEAD"} else None)

        def open_tool(path, inputs):
            assert tab.goto(BASE + "/tools/" + path, wait_until="networkidle").ok
            expect(tab.locator(".th-legacy-pdf-toolbar h1")).to_be_visible()
            reflow(tab, width)
            tab.locator('input[type="file"]').first.set_input_files(inputs)
            expect(tab.locator(".th-legacy-pdf-primary")).to_be_enabled(timeout=30000)
            reflow(tab, width)

        target = work / f"verified-{width}.pdf"
        open_tool("merge-pdfs", [left, right])
        with download(tab, tab.locator(".th-legacy-pdf-primary"), target) as pdf:
            assert [p.get_text().strip() for p in pdf] == ["MERGE FIRST", "MERGE SECOND"]
        print(f"PASS {width}px Merge: two downloaded pages in order", flush=True)

        open_tool("split-pdfs", source)
        tab.get_by_placeholder("From", exact=True).fill("2")
        tab.get_by_placeholder("To", exact=True).fill("3")
        tab.get_by_role("button", name="Add Another Range", exact=True).click()
        tab.get_by_placeholder("From", exact=True).nth(1).fill("1")
        tab.get_by_placeholder("To", exact=True).nth(1).fill("1")
        tab.locator(".th-legacy-pdf-primary").click()
        file_link = tab.get_by_role("link", name="File 1", exact=True)
        expect(file_link).to_be_visible(timeout=30000)
        reflow(tab, width)
        with download(tab, file_link, target) as pdf:
            assert [p.get_text().strip() for p in pdf] == ["MIDDLE PAGE", "LAST PAGE"]
        print(f"PASS {width}px Split: range and reachable result download", flush=True)

        open_tool("rotate-pdf-pages", source)
        tab.get_by_role("button", name="Rotate all pages right", exact=True).click()
        with download(tab, tab.locator(".th-legacy-pdf-primary"), target) as pdf:
            assert pdf[0].rotation == 90 and pdf[0].rect.width == 240 and pdf[0].rect.height == 360
        print(f"PASS {width}px Rotate: exported page rotated 90 degrees", flush=True)

        open_tool("delete-pdf-pages", source)
        deletes = tab.get_by_title("Delete", exact=True)
        expect(deletes).to_have_count(3, timeout=30000)
        deletes.nth(1).click()
        with download(tab, tab.locator(".th-legacy-pdf-primary"), target) as pdf:
            assert [p.get_text().strip() for p in pdf] == ["FIRST PAGE", "LAST PAGE"]
        assert not uploads, uploads
        print(f"PASS {width}px Delete: only the middle page removed; no uploads", flush=True)
        context.close()
    browser.close()
