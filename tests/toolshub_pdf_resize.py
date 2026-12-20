"""Verify resize exports against a synthetic, independently rendered source PDF."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from PIL import ImageChops
from playwright.sync_api import expect, sync_playwright
from reportlab.pdfgen import canvas

BASE = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
WIDTHS = [int(value) for value in os.getenv("TOOLSHUB_TEST_WIDTHS", "390,1440").split(",")]
PAPER = {"A4": (595.28, 841.89), "Letter": (612, 792)}


def make_fixture(path):
    with fitz.open() as pdf:
        for index, rotation in enumerate((90, 270, 180)):
            page = pdf.new_page(width=400, height=300)
            # Magenta must be completely outside the standard viewer's CropBox.
            if index == 1:
                page.draw_rect((10, 10, 125, 58), color=None, fill=(1, 0, 1))
            page.draw_rect((105, 90, 130, 112), color=None, fill=(1, 0, 0))
            page.draw_rect((300, 186, 323, 210), color=None, fill=(0, 0, 1))
            page.insert_text((150, 145), f"SOURCE VECTOR {index + 1}", fontsize=12)
            page.set_rotation(rotation)
            if index == 1:
                pdf.xref_set_key(page.xref, "MediaBox", "[35 25 435 325]")
                pdf.xref_set_key(page.xref, "CropBox", "[70 60 330 230]")
        pdf[0].insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(150, 120, 270, 145),
                            "uri": "https://example.com/"})
        pdf.new_page(width=400, height=300)
        only_annotation = pdf.new_page(width=400, height=300)
        mark = only_annotation.add_rect_annot(fitz.Rect(60, 60, 250, 200))
        mark.set_colors(stroke=(0, 1, 0))
        mark.update()
        pdf.save(path)


def pixel(pix, x, y):
    return pix.pixel(round(x), round(y))[:3]


def color_bbox(pix, rgb):
    channels = pix.pil_image().convert("RGB").split()
    masks = [channel.point(lambda value: 255 if value == match else 0)
             for channel, match in zip(channels, rgb)]
    return ImageChops.multiply(ImageChops.multiply(*masks[:2]), masks[2]).getbbox()


def check_result(source, target, paper):
    with fitz.open(source) as original, fitz.open(target) as resized:
        assert len(resized) == len(original) == 5
        assert len(original[0].get_links()) == 1 and original[-1].first_annot is not None
        w, h = PAPER[paper]
        for index, dest in enumerate(resized):
            assert abs(dest.rect.width - w) < .4 and abs(dest.rect.height - h) < .4
            assert dest.rotation == 0 and not dest.get_links() and dest.first_annot is None
            actual = dest.get_pixmap(annots=False)
            if index >= 3:
                assert actual.samples.count(255) == len(actual.samples), f"Page {index+1} should be blank"
                continue
            assert f"SOURCE VECTOR {index+1}" in dest.get_text(), "Expected selectable vector text"
            prior = original[index]
            expected = prior.get_pixmap(annots=False)
            factor = min(dest.rect.width / prior.rect.width, dest.rect.height / prior.rect.height)
            dx = (dest.rect.width - prior.rect.width * factor) / 2
            dy = (dest.rect.height - prior.rect.height * factor) / 2
            for rgb in ((255, 0, 0), (0, 0, 255)):
                before, after = color_bbox(expected, rgb), color_bbox(actual, rgb)
                assert before and after, (index, rgb, before, after)
                left, top, right, bottom = before
                for x, y in ((left + 3, top + 3), (right - 3, bottom - 3)):
                    xx, yy = dx + factor * x, dy + factor * y
                    assert pixel(actual, xx, yy) == rgb, (paper, index + 1, rgb, xx, yy)
                scaled = (dx + factor * left, dy + factor * top,
                          dx + factor * right, dy + factor * bottom)
                assert all(abs(a - b) <= 4 for a, b in zip(after, scaled)), (paper, index, rgb, after, scaled)
            assert color_bbox(actual, (255, 0, 255)) is None, "Content outside the source crop became visible"
            assert not dest.get_images(), "Must not rasterize vector pages"


with TemporaryDirectory(prefix="toolshub-resize-") as directory, sync_playwright() as pw:
    path = Path(directory)
    src, target = path / "synthetic-resize.pdf", path / "resized.pdf"
    make_fixture(src)
    forms = path / "synthetic-form.pdf"
    form_pdf = canvas.Canvas(str(forms), pagesize=(400, 300))
    form_pdf.acroForm.textfield(name="resize-fixture", value="FILLED VALUE",
                               x=100, y=130, width=140, height=25)
    form_pdf.showPage()
    form_pdf.save()
    proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
    launch = {"proxy": {"server": proxy, "bypass": "127.0.0.1,localhost"}} if proxy else {}
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    for width in WIDTHS:
        context = browser.new_context(accept_downloads=True, viewport={"width": width, "height": 800},
                                      color_scheme="dark" if width < 500 else "light")
        tab = context.new_page()
        writes = []
        context.on("request", lambda req: writes.append(req.url) if req.method not in {"GET", "HEAD"} else None)
        assert tab.goto(BASE + "/tools/pdf-tools?tool=resize-pdf", wait_until="domcontentloaded").ok
        f = tab.frame_locator("iframe")
        expect(f.locator("#drop")).to_be_visible(timeout=30000)
        f.locator("#pick").set_input_files(src)
        expect(f.locator("#go")).to_have_attribute("aria-describedby", "resizeScope")
        expect(f.locator("#resizeScope")).to_contain_text("Links and comments are removed")
        expect(f.locator("#resizeScope")).to_contain_text("may be blank")
        expect(f.locator("#resizeScope")).to_contain_text("not redaction")
        for paper in PAPER:
            f.locator("#paper").select_option(paper)
            f.locator("#go").click()
            link = f.locator("#out").get_by_role("link").first
            expect(link).to_be_visible(timeout=20000)
            with tab.expect_download() as handle:
                link.click()
            handle.value.save_as(target)
            check_result(src, target, paper)
            print(f"PASS {width}px {paper}: rotation, crop, margins, selectable text and blank pages", flush=True)
        f.locator("#pick").set_input_files(forms)
        f.locator("#paper").select_option("Letter")
        f.locator("#go").click()
        expect(link).to_be_visible(timeout=20000)
        with tab.expect_download() as handle:
            link.click()
        handle.value.save_as(target)
        with fitz.open(target) as output:
            assert "FILLED VALUE" in output[0].get_text()
            assert not list(output[0].widgets())
        assert not writes, writes
        print(f"PASS {width}px filled form appearance retained, widget flattened, zero uploads", flush=True)
        context.close()
    browser.close()
