"""Check compact discovery and actionable workspace search results."""
import os
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
widths = [int(value) for value in os.getenv("TOOLSHUB_TEST_WIDTHS", "390,1440").split(",")]
cases = [
    ("crop pdf", "Crop PDF", "crop-pdf"),
    ("pdf to csv", "PDF to CSV", "pdf-to-csv"),
    ("compare pdf", "Compare PDFs", "compare-pdfs"),
    ("redact area", "Redact area", "redact-area"),
]


def directory_count(page, text):
    expect(page.locator("main").get_by_role("status")).to_have_text(text)


with sync_playwright() as pw:
    proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
    launch = {"proxy": {"server": proxy, "bypass": "127.0.0.1,localhost"}} if proxy else {}
    engine = os.getenv("TOOLSHUB_BROWSER_ENGINE", "chromium")
    if engine == "chromium":
        launch.update(executable_path=os.getenv("CHROMIUM_BINARY"),
                      args=["--no-sandbox", "--disable-dev-shm-usage"])
    elif engine == "webkit" and (binary := os.getenv("WEBKIT_BINARY")):
        launch["executable_path"] = binary
    browser = getattr(pw, engine).launch(**launch)
    for width in widths:
        ctx = browser.new_context(viewport={"width": width, "height": 820},
                                  color_scheme="dark" if width < 500 else "light")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        assert page.goto(base + "/tools", wait_until="networkidle").ok
        search = page.get_by_role("searchbox")
        directory_count(page, "17 tools")
        for term, label, slug in cases:
            search.fill(term)
            expect(search).to_be_focused()
            result = page.locator("main a").filter(has=page.get_by_role("heading", name=label, exact=True))
            expect(result).to_have_count(1)
            # Directory search uses history.replaceState, not a navigation.
            # Verify the real location after React updates rather than waiting
            # for a browser navigation notification.
            page.wait_for_function("term => new URL(location.href).searchParams.get('search') === term", arg=term)
            href = "/tools/pdf-tools?" + urlencode({"tool": slug, "directorySearch": term})
            expect(result).to_have_attribute("href", href)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            result.focus()
            expect(result).to_be_focused()
            result.press("Enter")
            page.wait_for_url(lambda url: urlsplit(url).path == "/tools/pdf-tools" and parse_qs(urlsplit(url).query).get("tool") == [slug])
            frame_url = urlsplit(page.locator("iframe").get_attribute("src"))
            assert parse_qs(frame_url.query) == {"tool": [slug]}
            frame = page.frame_locator("iframe")
            expect(frame.locator("#title")).to_have_text(label, timeout=20000)
            expect(frame.locator("#modal")).to_be_visible()
            assert page.reload(wait_until="networkidle").ok
            expect(frame.locator("#title")).to_have_text(label, timeout=20000)
            page.go_back(wait_until="networkidle")
            expect(search).to_have_value(term)

        search.fill("csv")
        directory_count(page, "1 tool")
        expect(page.get_by_role("heading", name="PDF to CSV", exact=True)).to_be_visible()
        search.fill("redact")
        directory_count(page, "1 tool")
        expect(page.get_by_role("heading", name="Redact area", exact=True)).to_be_visible()
        search.fill("merge PDF")
        directory_count(page, "1 tool")
        expect(page.get_by_role("heading", name="Merge PDFs", exact=True)).to_be_visible()
        search.fill("qzxy-unmatched-xyz")
        directory_count(page, "0 tools")
        expect(page.get_by_text("No tools match that search.", exact=True)).to_be_visible()
        page.get_by_role("button", name="Clear filters", exact=True).click()
        directory_count(page, "17 tools")

        search.fill("crop pdf")
        page.get_by_role("button", name="Images", exact=True).click()
        directory_count(page, "0 tools")
        page.get_by_role("button", name="PDF", exact=True).click()
        expect(page.get_by_role("heading", name="Crop PDF", exact=True)).to_be_visible()
        page.get_by_role("button", name="All", exact=True).click()

        page.get_by_label("Directory language").select_option("ur")
        expect(page.locator("main")).to_have_attribute("dir", "rtl")
        search.fill("اکائیاں")
        expect(page.get_by_role("heading", name="اکائیاں تبدیل کریں", exact=True)).to_be_visible()
        search.fill("pdf to csv")
        csv_heading = page.get_by_role("heading", name="PDF to CSV", exact=True)
        expect(csv_heading).to_have_attribute("lang", "en")
        expect(csv_heading).to_have_attribute("dir", "auto")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert not errors, errors
        print(f"PASS {width}px search, keyboard links, reload/back, dedup, filters, Urdu and layout", flush=True)
        ctx.close()
    browser.close()
