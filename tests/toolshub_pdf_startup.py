"""Check startup failure and delayed readiness without uploading a document."""
import os
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
url = base + "/tools/pdf-tools?tool=edit-pdf"
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

def status(page):
    return page.get_by_role("region", name="PDF workspace status")

def assert_recovery(page):
    panel = status(page)
    expect(panel.get_by_role("status")).to_contain_text("hasn’t finished starting", timeout=18000)
    link = panel.get_by_role("link", name="Return to all tools")
    expect(link).to_have_attribute("href", "/tools")
    expect(link).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    return link

with sync_playwright() as pw:
    browser = pw.chromium.launch(**launch)
    for pattern, width, scheme in [
        ("**/pdf-studio/index.html?*", 320, "dark"),
        ("**/pdf-studio/workspace.js", 1440, "light"),
    ]:
        page = browser.new_page(viewport={"width": width, "height": 820}, color_scheme=scheme)
        attempts = []
        def block(route):
            attempts.append(route.request.url)
            route.fulfill(status=503, content_type="text/plain", body="Synthetic startup failure")
        page.route(pattern, block)
        assert page.goto(url, wait_until="domcontentloaded").ok
        link = assert_recovery(page)
        assert attempts, pattern
        before = len(attempts)
        page.wait_for_timeout(1000)
        assert len(attempts) == before, attempts
        assert page.url == url
        link.focus()
        expect(link).to_be_focused()
        link.press("Enter")
        page.wait_for_url("**/tools")
        expect(page.get_by_role("searchbox")).to_be_visible()
        print(f"PASS {pattern} unavailable at {width}px {scheme}: status and keyboard recovery", flush=True)
        page.close()

    # Return to the originating directory, not a default English empty catalogue.
    for width, locale, term, pattern, scheme in [
        (390, "ur", "اسکین", "**/pdf-studio/index.html?*", "dark"),
        (1440, "en", "OCR", "**/pdf-studio/workspace.js", "light"),
    ]:
        mobile = width < 500
        page = browser.new_page(viewport={"width": width, "height": 844},
                                color_scheme=scheme, has_touch=mobile, is_mobile=mobile)
        directory_params = {"search": term}
        if locale == "ur":
            directory_params["lang"] = "ur"
        assert page.goto(base + "/tools?" + urlencode(directory_params), wait_until="networkidle").ok
        expect(page.locator("main")).to_have_attribute("lang", locale)
        card = page.locator('a[href*="tool=ocr-pdf"]')
        expect(card).to_have_count(1)
        context = parse_qs(urlsplit(card.get_attribute("href")).query)
        assert context["tool"] == ["ocr-pdf"] and context["directorySearch"] == [term]
        assert context.get("directoryLang") == (["ur"] if locale == "ur" else None)
        page.route(pattern, lambda route: route.fulfill(status=503, body="Simulated failure"))
        if mobile:
            card.tap()
        else:
            card.focus()
            card.press("Enter")
        panel = page.locator(".th-pdf-startup")
        expect(panel).to_have_attribute("lang", locale)
        expect(panel).to_have_attribute("dir", "rtl" if locale == "ur" else "ltr")
        warning = "ابھی مکمل طور پر نہیں کھلی" if locale == "ur" else "hasn’t finished starting"
        expect(panel.get_by_role("status")).to_contain_text(warning, timeout=18000)
        # The catalogue language and search must not become the workspace's search.
        iframe_params = parse_qs(urlsplit(page.locator("iframe").get_attribute("src")).query)
        assert iframe_params == {"tool": ["ocr-pdf"]}
        link = panel.get_by_role("link", name="ٹولز کی فہرست پر واپس جائیں" if locale == "ur" else "Return to all tools")
        href = urlsplit(link.get_attribute("href"))
        assert href.path == "/tools" and parse_qs(href.query) == {k:[v] for k,v in directory_params.items()}
        assert not href.netloc and page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        if mobile:
            link.tap()
        else:
            link.focus()
            expect(link).to_be_focused()
            link.press("Enter")
        page.wait_for_url(lambda target: urlsplit(target).path == "/tools")
        expect(page.locator("main")).to_have_attribute("lang", locale)
        expect(page.get_by_role("searchbox")).to_have_value(term)
        page.unroute(pattern)
        if mobile:
            card.tap()
        else:
            card.press("Enter")
        frame = page.frame_locator("iframe")
        expect(frame.locator("#title")).to_have_text("OCR PDF", timeout=20000)
        expect(frame.locator("#modal")).to_be_visible()
        expect(panel).to_have_count(0)
        assert page.reload(wait_until="networkidle").ok
        expect(frame.locator("#title")).to_have_text("OCR PDF", timeout=20000)
        page.go_back(wait_until="domcontentloaded")
        expect(page.locator("main")).to_have_attribute("lang", locale)
        expect(page.get_by_role("searchbox")).to_have_value(term)
        print(f"PASS {locale} {width}px explicit recovery, normal startup, reload and Back retain directory context", flush=True)
        page.close()

    # Query input cannot redirect outside the directory or select an unsupported language.
    page = browser.new_page()
    page.route("**/pdf-studio/index.html?*", lambda route: route.fulfill(status=503))
    hostile = "https://example.invalid/?x=1&lang=ur"
    assert page.goto(url + "&" + urlencode({"directoryLang": "xx", "directorySearch": hostile, "return": "https://example.invalid"}), wait_until="domcontentloaded").ok
    panel = status(page)
    expect(panel).to_have_attribute("lang", "en")
    href = urlsplit(panel.get_by_role("link").get_attribute("href"))
    assert href.path == "/tools" and not href.netloc and parse_qs(href.query) == {"search": [hostile]}
    page.close()

    # Hold the module request past the warning threshold, then release it.
    page = browser.new_page(viewport={"width": 390, "height": 844}, color_scheme="dark")
    held = []
    page.route("**/pdf-studio/workspace.js", lambda route: held.append(route))
    assert page.goto(url, wait_until="domcontentloaded").ok
    assert_recovery(page)
    assert held
    before = len(held)
    # A message from the top window is not the frame’s ready signal.
    page.evaluate("window.postMessage({pdfWorkspaceReady: true}, location.origin)")
    expect(status(page)).to_be_visible()
    for route in held:
        route.continue_()
    frame = page.frame_locator("iframe")
    expect(frame.locator("#title")).to_have_text("Edit PDF", timeout=20000)
    expect(frame.locator("#modal")).to_be_visible()
    expect(status(page)).to_have_count(0)
    assert len(held) == before and page.url == url
    page.unroute("**/pdf-studio/workspace.js")
    assert page.reload(wait_until="networkidle").ok
    expect(frame.locator("#modal")).to_be_visible()
    expect(status(page)).to_have_count(0)
    print("PASS delayed startup recovers without navigation; normal reload opens original tool", flush=True)
    browser.close()
