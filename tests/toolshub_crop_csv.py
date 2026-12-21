"""Verify cropping stays within the visible page and CSV rows name source pages."""
import csv
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
WIDTHS = [int(n) for n in os.getenv("TOOLSHUB_TEST_WIDTHS", "390,1440").split(",")]


def pdf_fixtures(directory):
    crop, text = directory / "crop.pdf", directory / "text.pdf"
    with fitz.open() as pdf:
        for index in range(2):
            p = pdf.new_page(width=600, height=800)
            p.draw_rect((45, 140, 58, 168), color=None, fill=(1, 0, 1))
            p.draw_rect((150, 200, 185, 228), color=None, fill=(0, 0, 1))
            pdf.xref_set_key(p.xref, "MediaBox", "[35 25 635 825]")
            pdf.xref_set_key(p.xref, "CropBox", "[80 90 500 700]")
            p.set_rotation(90 if index == 0 else 270)
            if index == 1:
                pdf.xref_set_key(p.xref, "UserUnit", "2")
        pdf.save(crop)
    with fitz.open() as pdf:
        for index in range(1, 6):
            p = pdf.new_page(width=400, height=300)
            if index == 2:
                continue
            p.insert_text((30, 60), {4: 'page 4, has "quotes"', 5: 'source page five'}.get(index, f"source page {index}"), fontsize=13)
            if index == 4:
                p.insert_text((30, 82), "second line", fontsize=13)
        pdf.save(text)
    return crop, text


def media(pdf, page):
    return pdf.xref_get_key(page.xref, "MediaBox")[1]


def raw_crop(pdf, page):
    return tuple(float(v) for v in pdf.xref_get_key(page.xref, "CropBox")[1].strip("[]").split())


with TemporaryDirectory(prefix="toolshub-crop-csv-") as d, sync_playwright() as pw:
    out = Path(d)
    crop, source = pdf_fixtures(out)
    proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
    launch = {"proxy": {"server": proxy, "bypass": "127.0.0.1,localhost"}} if proxy else {}
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    for width in WIDTHS:
        ctx = browser.new_context(accept_downloads=True, viewport={"width": width, "height": 820},
                                  color_scheme="dark" if width < 500 else "light")
        tab = ctx.new_page()
        writes = []
        ctx.on("request", lambda req: writes.append(req.url) if req.method not in {"GET", "HEAD"} else None)
        f = tab.frame_locator("iframe")

        def open_tool(slug, path):
            assert tab.goto(BASE + "/tools/pdf-tools?tool=" + slug, wait_until="domcontentloaded").ok
            expect(f.locator("#drop")).to_be_visible(timeout=30000)
            f.locator("#pick").set_input_files(path)

        def download(ext):
            f.locator("#go").click()
            link = f.locator("#out").get_by_role("link").first
            expect(link).to_be_visible(timeout=20000)
            with tab.expect_download(timeout=30000) as handle:
                link.click()
            p = out / ("output." + ext)
            handle.value.save_as(p)
            return p

        def set_crop(ids, margin):
            f.locator("#range").fill(ids)
            f.locator("#margin").fill(str(margin))

        def verify_crop(p, expected):
            with fitz.open(p) as pdf:
                assert [raw_crop(pdf, page) for page in pdf] == expected
                assert [page.rotation for page in pdf] == [90, 270]
                assert all(media(pdf, page) == "[35 25 635 825]" for page in pdf)
                # Cropping must not bring the hidden marker back into the viewed area.
                pix = pdf[0].get_pixmap()
                pixels = {pix.pixel(x, y)[:3] for y in range(1, pix.height, 3) for x in range(1, pix.width, 3)}
                assert (255, 0, 255) not in pixels and (0, 0, 255) in pixels

        open_tool("crop-pdf", crop)
        expect(f.locator("#viewer .sheet canvas")).to_be_visible(timeout=30000)
        set_crop("1", 20)
        mark = f.locator("#viewer .sheet .mark")
        expect(mark).to_be_visible()
        expect(f.locator("#go")).to_have_attribute("aria-describedby", "cropScope")
        expect(f.locator("#cropScope")).to_contain_text("not redaction")
        verify_crop(download("pdf"), [(100, 110, 480, 680), (80, 90, 500, 700)])

        open_tool("crop-pdf", crop)
        expect(f.locator("#viewer .sheet canvas")).to_be_visible(timeout=30000)
        set_crop("2", 20)
        expect(mark).to_have_count(0)
        f.locator("#nextPage").click()
        expect(mark).to_be_visible()
        with fitz.open(crop) as before:
            physical_width = before[1].rect.width
        actual, shown_width = mark.evaluate(
            "node => [parseFloat(node.style.inset), node.parentElement.clientWidth]"
        )
        assert abs(actual - 20 * shown_width / physical_width) < .05, (actual, shown_width, physical_width)
        verify_crop(download("pdf"), [(80, 90, 500, 700), (90, 100, 490, 690)])

        open_tool("crop-pdf", crop)
        set_crop("all", 0)
        verify_crop(download("pdf"), [(80, 90, 500, 700)] * 2)
        set_crop("1", 210)
        f.locator("#go").click()
        expect(f.locator("#status")).to_contain_text("smaller than half")
        expect(f.locator("#out a")).to_have_count(0)
        print(f"PASS {width}px Crop: existing visible bounds, rotations, UserUnit, zero and invalid margin", flush=True)

        open_tool("pdf-to-csv", source)
        f.locator("#range").fill("5,3-4")
        with download("csv").open(newline="", encoding="utf-8") as stream:
            rows = list(csv.reader(stream))
        assert rows == [["Page", "Text"], ["5", "source page five"], ["3", "source page 3"],
                        ["4", 'page 4, has "quotes"'], ["4", "second line"]], rows
        f.locator("#range").fill("1-3")
        with download("csv").open(newline="", encoding="utf-8") as stream:
            rows = list(csv.reader(stream))
        assert rows == [["Page", "Text"], ["1", "source page 1"], ["3", "source page 3"]], rows
        f.locator("#range").fill("2")
        f.locator("#go").click()
        expect(f.locator("#status")).to_contain_text("No readable text found")
        expect(f.locator("#out a")).to_have_count(0)
        assert not writes, writes
        print(f"PASS {width}px CSV: source labels, requested order, multiple lines, quoting, blanks and zero uploads", flush=True)
        ctx.close()
    browser.close()
