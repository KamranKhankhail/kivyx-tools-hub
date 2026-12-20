"""Verify source-relative rotation in direct-PDF previews and downloaded files."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
WIDTHS = [int(value) for value in os.getenv("TOOLSHUB_TEST_WIDTHS", "390,1440").split(",")]
CORNERS = {0: (.15, .15), 90: (.85, .15), 180: (.85, .85), 270: (.15, .85)}
LABELS = ["SOURCE FIRST", "SOURCE MIDDLE", "SOURCE LAST"]


def fixture(path, pages):
    with fitz.open() as pdf:
        for label, angle in pages:
            page = pdf.new_page(width=360, height=240)
            page.draw_rect((36, 24, 72, 48), color=None, fill=(1, 0, 0))
            page.insert_text((106, 114), label, fontsize=20)
            page.set_rotation(angle)
        pdf.save(path)


def check_pdf(path, expected):
    with fitz.open(path) as pdf:
        assert len(pdf) == len(expected)
        for page, (label, angle) in zip(pdf, expected):
            assert page.get_text().strip() == label, (path, page.get_text(), label)
            assert page.rotation == angle, (path, label, page.rotation, angle)
            pix = page.get_pixmap()
            x, y = CORNERS[angle]
            assert pix.pixel(int(x * pix.width), int(y * pix.height))[:3] == (255, 0, 0)


def assert_canvas(tab, angle):
    x, y = CORNERS[angle]
    tab.wait_for_function(
        """([x, y]) => {
          const c = document.querySelector('canvas');
          if (!c || !c.width || !c.height) return false;
          const p = c.getContext('2d').getImageData(Math.floor(c.width * x), Math.floor(c.height * y), 1, 1).data;
          return p[0] > 220 && p[1] < 25 && p[2] < 25 && p[3] === 255;
        }""",
        arg=[x, y],
        timeout=10000,
    )


with TemporaryDirectory(prefix="toolshub-relative-rotation-") as directory, sync_playwright() as pw:
    work = Path(directory)
    source, extra = work / "source.pdf", work / "addition.pdf"
    fixture(source, list(zip(LABELS, [90, 180, 270])))
    fixture(extra, [("ADDITION", 0)])
    proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
    launch = {"proxy": {"server": proxy, "bypass": "127.0.0.1,localhost"}} if proxy else {}
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    for width in WIDTHS:
        context = browser.new_context(accept_downloads=True, viewport={"width": width, "height": 850})
        tab = context.new_page()
        writes = []
        context.on("request", lambda req: writes.append(req.url) if req.method not in {"GET", "HEAD"} else None)
        toolbar = tab.locator(".th-legacy-pdf-toolbar")
        primary = toolbar.locator(".th-legacy-pdf-primary")
        target = work / "result.pdf"

        def button(name, scope=tab):
            return scope.get_by_role("button", name=name, exact=True)

        def open_tool(route, files=source):
            assert tab.goto(f"{BASE}/tools/{route}", wait_until="networkidle").ok
            tab.locator('input[type="file"]').first.set_input_files(files)
            expect(primary).to_be_enabled(timeout=30000)

        def save(control, filename=target):
            expect(control).to_be_enabled(timeout=30000)
            with tab.expect_download(timeout=30000) as event:
                control.click()
            event.value.save_as(filename)

        def preview(control, angle, heading="source.pdf - Page"):
            control.click()
            assert_canvas(tab, angle)
            tab.get_by_role("heading", name=heading, exact=False).locator("..").get_by_role("button").click()
            expect(tab.locator("canvas")).to_have_count(0)

        def verify(control, angles, labels=LABELS):
            save(control)
            check_pdf(target, list(zip(labels, angles)))

        open_tool("rotate-pdf-pages")
        thumb = tab.get_by_role("img", name="Page 1", exact=True)
        assert thumb.evaluate("img => img.naturalWidth === 120 && img.naturalHeight === 180")
        preview(button("Preview Page").first, 90)
        verify(primary, [90, 180, 270])
        button("Rotate all pages right").click()
        preview(button("Preview Page").first, 180)
        verify(primary, [180, 270, 0])
        button("Reset all rotations").click()
        button("Rotate left").first.click()
        preview(button("Preview Page").first, 0)
        verify(button("Download Page").first, [0], LABELS[:1])
        verify(primary, [0, 180, 270])
        button("Reset all rotations").click()
        preview(button("Preview Page").first, 90)
        verify(primary, [90, 180, 270])
        print(f"PASS {width}px Rotate: thumbnail, preview, relative turns, reset, individual and full exports", flush=True)

        open_tool("delete-pdf-pages")
        preview(button("Preview Page").first, 90)
        tab.get_by_title("Delete", exact=True).nth(1).click()
        button("Rotate left").first.click()
        preview(button("Preview Page").first, 0)
        verify(primary, [0, 270], [LABELS[0], LABELS[2]])
        print(f"PASS {width}px Delete: preview, exact selection and untouched orientation", flush=True)

        open_tool("merge-pdfs", [source, extra])
        expect(tab.get_by_role("img", name="addition.pdf", exact=True)).to_be_visible()
        merge_preview = tab.get_by_title("Preview", exact=True).first
        preview(merge_preview, 90, heading="source.pdf")
        button("Rotate right", toolbar).click()
        preview(merge_preview, 180, heading="source.pdf")
        verify(primary, [180, 270, 0, 90], LABELS + ["ADDITION"])
        toolbar.locator("button").filter(has_text="Pages").click()
        button("Rotate left").nth(1).click()
        verify(primary, [90, 270, 0, 90], LABELS + ["ADDITION"])
        button("Reset all rotations", toolbar).click()
        verify(primary, [90, 180, 270, 0], LABELS + ["ADDITION"])
        print(f"PASS {width}px Merge: preview, preserved page order, relative angles and reset", flush=True)

        open_tool("split-pdfs")
        button("Rotate all left", toolbar).click()
        tab.get_by_placeholder("From", exact=True).fill("1")
        tab.get_by_placeholder("To", exact=True).fill("2")
        verify(button("Download Range").first, [0, 90], LABELS[:2])
        verify(primary, [0, 90], LABELS[:2])

        open_tool("split-pdfs")
        button("Rotate all left", toolbar).click()
        button("Fixed Range").click()
        tab.get_by_placeholder("Pages per file").fill("2")
        primary.click()
        verify(tab.get_by_role("link", name="File 1", exact=True), [0, 90], LABELS[:2])

        open_tool("split-pdfs")
        toolbar.locator("button").filter(has_text="Extract Pages").click()
        preview(button("Preview page").first, 90)
        button("Rotate left").first.click()
        preview(button("Preview page").first, 0)
        verify(button("Download Page").first, [0], LABELS[:1])
        button("Select All").click()
        primary.click()
        verify(tab.get_by_role("link", name="File 1", exact=True), [0], LABELS[:1])
        archive = work / "parts.zip"
        save(button("Download All (ZIP)").first, archive)
        with ZipFile(archive) as zipped:
            parts = sorted(item.filename for item in zipped.infolist() if not item.is_dir())
            assert len(parts) == 3 and all(name.endswith(".pdf") for name in parts), parts
            for name, label, angle in zip(parts, LABELS, [0, 180, 270]):
                target.write_bytes(zipped.read(name))
                check_pdf(target, [(label, angle)])
        tab.get_by_text("Merge extracted pages into one PDF", exact=True).click()
        verify(primary, [0, 180, 270])
        assert not writes, writes
        print(f"PASS {width}px Split: custom, fixed, individual, ZIP and merged extracts; no uploads", flush=True)
        context.close()
    browser.close()
