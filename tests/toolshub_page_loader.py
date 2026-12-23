"""Featured, unsearched links exercise retained App Router navigation."""
import os
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
engine = os.getenv("TOOLSHUB_BROWSER_ENGINE", "chromium")
launch = {}
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}
if engine == "chromium":
    launch.update(executable_path=os.getenv("CHROMIUM_BINARY"),
                  args=["--no-sandbox", "--disable-dev-shm-usage"])
elif binary := os.getenv("WEBKIT_BINARY"):
    launch["executable_path"] = binary

KEYS_RESTORED = """() => ['PageDown','PageUp','ArrowUp','ArrowDown','Home','End'].every(key => {
    const event = new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true});
    document.body.dispatchEvent(event);
    return !event.defaultPrevented;
})"""

with sync_playwright() as pw:
    browser = getattr(pw, engine).launch(**launch)
    for width, locale, slug, title in [
        (320, "en", "ocr-pdf", "OCR PDF"),
        (390, "ur", "ocr-pdf", "OCR PDF"),
        (1440, "en", "edit-pdf", "Edit PDF"),
    ]:
        mobile = width < 500
        page = browser.new_page(viewport={"width": width, "height": 844},
                                has_touch=mobile, color_scheme="dark" if mobile else "light")
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        url = base + "/tools" + ("?lang=ur" if locale == "ur" else "")
        assert page.goto(url, wait_until="networkidle").ok
        expect(page.locator("main")).to_have_attribute("lang", locale)
        expect(page.get_by_role("searchbox")).to_have_value("")
        card = page.locator(f'main a[href*="tool={slug}"]')
        expect(card).to_have_count(1)
        if mobile:
            card.tap()
        else:
            card.focus()
            card.press("Enter")
        page.wait_for_url(lambda value: urlsplit(value).path == "/tools/pdf-tools")
        params = parse_qs(urlsplit(page.url).query)
        assert params["tool"] == [slug]
        assert params.get("directoryLang") == (["ur"] if locale == "ur" else None)
        frame = page.frame_locator("iframe")
        expect(frame.locator("#title")).to_have_text(title, timeout=20000)
        expect(frame.locator("#modal")).to_be_visible()
        expect(page.locator("[data-page-loader]")).to_have_count(0, timeout=2000)
        assert page.evaluate(KEYS_RESTORED), "Navigation leaked a global key listener"
        # A real pointer must reach the iframe, not a top-level overlay.
        frame.locator("#close").click(timeout=5000)
        expect(frame.locator("#modal")).not_to_be_visible()
        page.evaluate("history.back()")
        page.wait_for_url(url)
        expect(page.locator("main")).to_have_attribute("lang", locale)
        expect(page.get_by_role("searchbox")).to_have_value("")
        assert page.evaluate(KEYS_RESTORED)
        if page.evaluate("document.documentElement.scrollHeight > innerHeight + 100"):
            page.evaluate("window.scrollTo(0, 0)")
            page.locator("body").press("PageDown")
            page.wait_for_function("scrollY > 0")
        page.evaluate("history.forward()")
        page.wait_for_url(lambda value: urlsplit(value).path == "/tools/pdf-tools")
        expect(frame.locator("#title")).to_have_text(title, timeout=20000)
        expect(frame.locator("#modal")).to_be_visible()
        assert page.evaluate(KEYS_RESTORED)
        assert not errors, errors
        page.close()
        print(f"PASS {engine} {width}px {locale}: featured {title}, input, back/forward", flush=True)

    page = browser.new_page(viewport={"width":1440,"height":820}, reduced_motion="reduce")
    assert page.goto(base + "/tools", wait_until="networkidle").ok
    card = page.locator('main a[href*="tool=ocr-pdf"]')
    if engine == "chromium":
        # Headless Chromium may not expose the browser's new background tab.
        # In either case, the original tab must remain fully usable.
        card.click(modifiers=["Control"])
        page.wait_for_timeout(400)
        for new_tab in page.context.pages:
            if new_tab != page:
                new_tab.wait_for_url(lambda value: urlsplit(value).path == "/tools/pdf-tools" and
                                     parse_qs(urlsplit(value).query).get("tool") == ["ocr-pdf"])
                new_tab.close()
        assert page.url == base + "/tools"
        page.wait_for_timeout(400)
        assert page.evaluate(KEYS_RESTORED)
        expect(page.locator("[data-page-loader]")).to_have_count(0)

    # Prevent native navigation for these isolated synthetic controls so we
    # can examine the original document. A stalled cross-path click may show
    # the indicator, but must never prevent scroll, keyboard, or interaction.
    page.evaluate("""() => {
      const box = document.createElement('div');
      box.id='loader-fixtures';
      box.innerHTML = '<a id="query-fixture" href="/tools?search=pdf">query</a> ' +
        '<a id="hash-fixture" href="/tools#test">hash</a> ' +
        '<a id="target-fixture" href="/tools/pdf-tools" target="_blank">target</a> ' +
        '<a id="download-fixture" href="/tools/pdf-tools" download>download</a> ' +
        '<a id="stalled-fixture" href="/tools/pdf-tools">stalled</a> ' +
        '<button id="still-interactive">interactive</button>';
      box.addEventListener('click', e => e.preventDefault());
      box.style.cssText='position:fixed;bottom:10px;left:10px;z-index:30000;background:white;padding:12px';
      document.body.append(box);
      document.getElementById('still-interactive').onclick = e => e.target.textContent='clicked';
    }""")
    for selector in ["#query-fixture", "#hash-fixture", "#target-fixture", "#download-fixture"]:
        page.locator(selector).click()
        page.wait_for_timeout(250)
        expect(page.locator("[data-page-loader]")).to_have_count(0)
        assert page.evaluate(KEYS_RESTORED)
    for modifier in ["Control", "Meta", "Shift", "Alt"]:
        page.locator("#stalled-fixture").click(modifiers=[modifier])
        page.wait_for_timeout(250)
        expect(page.locator("[data-page-loader]")).to_have_count(0)
        assert page.evaluate(KEYS_RESTORED)
    page.locator("#stalled-fixture").click()
    loader = page.locator("[data-page-loader]")
    expect(loader).to_be_visible(timeout=2000)
    assert loader.evaluate("(e)=>getComputedStyle(e).pointerEvents") == "none"
    assert loader.evaluate("(e)=>getComputedStyle(e,'::before').animationName") == "none"
    assert page.evaluate(KEYS_RESTORED)
    page.locator("#still-interactive").click()
    expect(page.locator("#still-interactive")).to_have_text("clicked")
    expect(loader).to_have_count(0, timeout=7000)
    assert page.evaluate(KEYS_RESTORED)
    print(f"PASS {engine}: non-navigation exclusions, bounded non-blocking indicator, reduced motion", flush=True)
    browser.close()
