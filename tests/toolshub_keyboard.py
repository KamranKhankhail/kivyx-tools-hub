"""Keyboard chooser, export and focus checks; needs Playwright, PyMuPDF and Pillow."""
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from PIL import Image
from playwright.sync_api import expect, sync_playwright


base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
engine = os.getenv("BROWSER_ENGINE", "chromium")
proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
standalone = os.getenv("TOOLSHUB_STANDALONE") == "1"
width = int(os.getenv("TOOLSHUB_VIEWPORT_WIDTH", "1280"))
launch = {"proxy": {"server": proxy}} if proxy else {}
if engine == "chromium":
    launch.update(executable_path=os.getenv("CHROMIUM_BINARY"), args=["--no-sandbox", "--disable-dev-shm-usage"])


with TemporaryDirectory(prefix="toolshub-keyboard-") as directory, sync_playwright() as pw:
    work = Path(directory)
    original = work / "example.pdf"
    with fitz.open() as pdf:
        pdf.new_page(width=500, height=300).insert_text((40, 180), "Original document")
        pdf.save(original)
    image, attachment = work / "synthetic-image.png", work / "synthetic-attachment.txt"
    Image.new("RGB", (24, 24), (245, 10, 100)).save(image)
    attachment.write_text("SYNTHETIC ATTACHMENT PAYLOAD", encoding="utf-8")
    browser = getattr(pw, engine).launch(**launch)
    requests = []
    path = "/pdf-studio/index.html" if standalone else "/tools/pdf-tools"
    def open_directory():
        tab = browser.new_page(accept_downloads=True, viewport={"width": width, "height": 850})
        tab.on("request", lambda request: requests.append(request))
        tab.on("filechooser", lambda _: None)  # Keep interception installed for the whole page.
        page = tab if standalone else tab.frame_locator('iframe[title="ToolsHub PDF Tools"]')
        response = tab.goto(base + path, wait_until="domcontentloaded")
        assert response and response.ok
        expect(page.locator("#grid .card").first).to_be_visible(timeout=30000)
        return tab, page

    def reach(control, direction="Tab"):
        # Never focus or click the target directly: navigate from current focus.
        for _ in range(130):
            if control.evaluate("(el) => document.activeElement === el"):
                return
            tab.keyboard.press(direction)
        raise AssertionError("Not reachable by keyboard: " + str(control))

    def choose_file(control, key, file):
        reach(control)
        with tab.expect_file_chooser() as event:
            tab.keyboard.press(key)
        event.value.set_files(file)
        expect(control).to_be_focused()

    for name, secondary, key in (("Add image", image, "Space"), ("Add attachment", attachment, "Enter")):
        tab, page = open_directory()
        opener = page.get_by_role("button", name=re.compile(r"^" + re.escape(name) + r"\b"))
        reach(opener)
        tab.keyboard.press("Enter")
        expect(page.locator("#title")).to_have_text(name)
        choose_file(page.locator("#drop"), key, original)
        expect(page.locator("#viewer .sheet")).to_be_visible(timeout=30000)
        control = page.locator("#extraChoose")
        choose_file(control, key, secondary)
        expect(page.locator("#filename")).to_have_text(secondary.name)
        go = page.locator("#go")
        reach(go)
        tab.keyboard.press("Enter")
        link = page.locator("#out a")
        expect(link).to_be_visible(timeout=30000)
        reach(link)
        output = work / (name + ".pdf")
        with tab.expect_download() as event:
            tab.keyboard.press("Enter")
        event.value.save_as(output)
        with fitz.open(output) as pdf:
            assert "Original document" in pdf[0].get_text()
            if secondary == image:
                assert pdf[0].get_images(), "Image not embedded in output"
                r, g, b = pdf[0].get_pixmap().pixel(80, 90)
                assert r > 225 and g < 30 and 75 < b < 125, "Image not painted on the page"
            else:
                assert pdf.embfile_get(attachment.name) == attachment.read_bytes()
        tab.keyboard.press("Escape")
        expect(page.locator("#modal")).not_to_be_visible()
        expect(opener).to_be_focused()
        print(f"PASS {name}: Tab, {key} chooser, downloaded output, Escape and return focus", flush=True)
        tab.close()

    tab, page = open_directory()
    group = page.get_by_role("button", name="Organize", exact=True)
    reach(group)
    tab.keyboard.press("Space")
    expect(group).to_be_focused()
    expect(group).to_have_attribute("aria-pressed", "true")
    selectors = [page.get_by_role("button", name=f"Favorite {name}", exact=True)
                 for name in ("Merge PDF", "Split PDF", "Rotate PDF")]
    for star in selectors:
        reach(star)
        tab.keyboard.press("Space")
        expect(star).to_be_focused()
        expect(star).to_have_attribute("aria-pressed", "true")
    favorites = page.get_by_role("button", name="Favorites", exact=True)
    reach(favorites, "Shift+Tab")
    tab.keyboard.press("Enter")
    expect(favorites).to_be_focused()
    expect(favorites).to_have_attribute("aria-pressed", "true")
    reach(selectors[1])
    tab.keyboard.press("Space")
    expect(selectors[2]).to_be_focused()
    tab.keyboard.press("Space")
    expect(selectors[0]).to_be_focused()
    tab.keyboard.press("Space")
    expect(favorites).to_be_focused()
    expect(page.locator("#grid")).to_contain_text("Star a tool")
    assert not [req.url for req in requests if req.method not in {"GET", "HEAD"}], "Unexpected upload"
    browser.close()
    print(f"PASS {engine} {width}px: pressed states, favorite focus and no uploads", flush=True)
