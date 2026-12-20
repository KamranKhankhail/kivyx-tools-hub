"""Synthetic area-redaction export test. Needs Playwright, PyMuPDF and Tesseract."""
import os
from pathlib import Path
from subprocess import check_output
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

import fitz
from playwright.sync_api import expect, sync_playwright


base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
launch = {"proxy": {"server": proxy}} if proxy else {}
marker = "SAMPLE ORCHID"


def create_fixture(path, rotated=False):
    with fitz.open() as document:
        first = document.new_page(width=500, height=300)
        first.insert_text((56, 93), marker, fontsize=22)
        # Nonwhite pixels at the top and bottom edges of the marked area.
        for y in (61, 117):
            first.draw_rect(fitz.Rect(51, y, 235, y + 1), color=None, fill=(1, 0, 0))
        first.insert_text((50, 182), "FIRST PAGE CONTROL", fontsize=22)
        second = document.new_page(width=500, height=300)
        second.insert_text((55, 94), marker, fontsize=22)
        second.insert_link({
            "kind": fitz.LINK_URI, "from": fitz.Rect(55, 70, 244, 97),
            "uri": "https://example.invalid/synthetic-link",
        })
        field = fitz.Widget()
        field.rect = fitz.Rect(55, 120, 190, 144)
        field.field_name = "SYNTHETIC_FORM_FIELD"
        field.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        field.field_value = "FORM CONTROL"
        second.add_widget(field)
        if rotated:
            document[0].set_rotation(90)
        document.set_metadata({"title": "SYNTHETIC_METADATA_TITLE"})
        document.set_xml_metadata("<xmp>SYNTHETIC_XMP_MARKER</xmp>")
        document.embfile_add("synthetic-test.txt", b"SYNTHETIC_ATTACHMENT_MARKER")
        document.save(path)


def ocr(page, path):
    page.get_pixmap(matrix=fitz.Matrix(2, 2)).save(path)
    return check_output(["tesseract", str(path), "stdout", "--psm", "11"], text=True)


with TemporaryDirectory(prefix="toolshub-redaction-") as directory, sync_playwright() as pw:
    work = Path(directory)
    fixture, rotated, output = (work / p for p in ("fixture.pdf", "rotated.pdf", "result.pdf"))
    create_fixture(fixture)
    create_fixture(rotated, rotated=True)
    browser = pw.chromium.launch(
        executable_path=os.getenv("CHROMIUM_BINARY"),
        args=["--no-sandbox", "--disable-dev-shm-usage"],
        **launch,
    )
    tab = browser.new_page(accept_downloads=True, viewport={"width": 390, "height": 844}, has_touch=True)
    requests = []
    tab.on("request", lambda request: requests.append(request))
    standalone = os.getenv("TOOLSHUB_STANDALONE") == "1"
    path = "/pdf-studio/index.html" if standalone else "/tools/pdf-tools"
    response = tab.goto(base + path + "?tool=redact-area", wait_until="domcontentloaded")
    assert response and response.ok
    page = tab if standalone else tab.frame_locator('iframe[title="ToolsHub PDF Tools"]')
    expect(page.locator("#title")).to_have_text("Redact area", timeout=30000)
    page.locator("#pick").set_input_files(fixture)
    sheet = page.locator("#viewer .sheet")
    expect(sheet).to_be_visible(timeout=30000)
    warning = page.locator("#redactionScope")
    expect(warning).to_be_visible()
    expect(warning).to_contain_text("every page")
    expect(warning).to_contain_text("Text selection, links and form fields will be lost.")
    expect(warning).to_contain_text("Check all pages")
    expect(page.locator("#go")).to_have_attribute("aria-describedby", "redactionScope")
    # Draw a region through Chromium's mobile touch input.
    sheet.scroll_into_view_if_needed()
    bounds = sheet.bounding_box()
    assert bounds
    touch = tab.context.new_cdp_session(tab)
    for event_type, fraction in (("touchStart", (.1, .2)), ("touchMove", (.5, .4)), ("touchEnd", None)):
        points = [] if fraction is None else [{
            "x": bounds["x"] + bounds["width"] * fraction[0],
            "y": bounds["y"] + bounds["height"] * fraction[1],
        }]
        touch.send("Input.dispatchTouchEvent", {"type": event_type, "touchPoints": points})
    assert abs(float(page.locator("#w").input_value()) - 40) < 2, "Touch drag did not set the width"
    assert abs(float(page.locator("#h").input_value()) - 20) < 2, "Touch drag did not set the height"
    # Exercise the real coordinate controls (also usable by keyboard).
    for field, value in {"x": "10", "y": "20", "w": "40", "h": "20"}.items():
        page.locator("#" + field).fill(value)
    page.locator("#go").click()
    download = page.locator("#out a")
    expect(download).to_be_visible(timeout=30000)
    with tab.expect_download() as event:
        download.click()
    event.value.save_as(output)
    with fitz.open(output) as result:
        assert len(result) == 2
        assert all(p.rect == fitz.Rect(0, 0, 500, 300) for p in result)
        assert all(not p.get_text().strip() and not p.get_links() and not list(p.widgets()) for p in result)
        assert not result.embfile_names() and not result.get_xml_metadata()
        assert result.metadata["title"] != "SYNTHETIC_METADATA_TITLE"
        raster = result[0].get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
        for x, y in ((53, 61), (224, 61), (53, 117), (224, 117), (125, 93)):
            assert max(raster.pixel(x * 2, y * 2)) < 25, (x, y)
        first, second = (ocr(result[i], work / f"page-{i+1}.png") for i in range(2))
        assert "FIRST PAGE CONTROL" in first.upper() and marker not in first.upper(), first
        assert marker in second.upper(), second
    print("PASS: target area masked, repeated content outside scope retained, all pages rasterized")
    page.locator("#pick").set_input_files(rotated)
    page.locator("#go").click()
    expect(page.locator("#status")).to_contain_text("Use an unrotated page.", timeout=30000)
    expect(download).to_have_count(0)
    assert not [r.url for r in requests if r.method not in {"GET", "HEAD"}], "Unexpected upload"
    assert not [r.url for r in requests if r.url.startswith("http") and urlparse(r.url).netloc != urlparse(base).netloc]
    browser.close()
    print("PASS: rotated page rejected, without a result or a PDF upload")
