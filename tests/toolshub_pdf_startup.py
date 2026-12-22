"""Check startup failure and delayed readiness without uploading a document."""
import os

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
