"""Synthetic responsive/theme/locale checks. Start the production build first."""
import os
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from reportlab.pdfgen import canvas

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:3000")
engine = os.getenv("BROWSER_ENGINE", "chromium")
viewports = [(320, 568), (390, 844), (844, 390), (768, 1024), (1024, 768), (1440, 900)]
launch = {}
if browser_binary := os.getenv("CHROMIUM_BINARY"):
    launch = {"executable_path": browser_binary, "args": ["--no-sandbox", "--disable-dev-shm-usage"]}

with TemporaryDirectory(prefix="toolshub-experience-") as tmp, sync_playwright() as p:
    fixture = Path(tmp) / ("اردو-عربی-ä-測試-" + "a"*55 + ".pdf")
    doc = canvas.Canvas(str(fixture))
    doc.drawString(80, 500, "Theme must not discard this PDF")
    doc.save()
    browser = getattr(p, engine).launch(**launch)
    for theme, width_height, lang in [
        (native, viewport, loc)
        for native in ["light", "dark"]
        for viewport in viewports
        for loc in ["en-US", "ur-PK"]
    ]:
        width, height = width_height
        context = browser.new_context(viewport={"width": width, "height": height}, locale=lang,
                                      color_scheme=theme, reduced_motion="reduce")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        suffix = "?lang=ur" if lang.startswith("ur") else ""
        assert page.goto(base + "/tools" + suffix).ok
        container = page.locator("main.th-experience")
        expect(container).to_have_attribute("dir", "rtl" if suffix else "ltr")
        expect(page.locator("html")).to_have_attribute("data-toolshub-theme", theme)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), (width, height, lang)
        srch = container.get_by_role("searchbox")
        srch.fill("کیو آر" if suffix else "qr code")
        expect(container.get_by_role("heading", name="کیو آر کوڈ بنائیں" if suffix else "QR code generator")).to_be_visible()
        expect(container.get_by_role("status")).to_contain_text("1")
        assert page.goto(base + "/tools/pdf-tools?tool=edit-pdf").ok
        f = page.frame_locator('iframe[title="ToolsHub PDF Tools"]')
        expect(f.locator("html")).to_have_attribute("data-toolshub-theme", theme)
        expect(f.locator("#title")).to_have_text("Edit PDF")
        assert f.locator("html").evaluate("el=>el.scrollWidth <= el.clientWidth + 1"), (width,height,lang)
        page.keyboard.press("Escape")
        expect(f.locator("#modal")).not_to_be_visible()
        assert not errors, errors
        context.close()
    print(f"PASS {engine}: 24 PDF/directory combinations (6 viewports, 2 OS themes, English + Urdu directory)", flush=True)

    context = browser.new_context(locale="de-DE", viewport={"width":390, "height":844})
    page = context.new_page()
    page.goto(base + "/tools")
    page.get_by_label("Appearance").select_option("dark")
    expect(page.locator("html")).to_have_attribute("data-toolshub-theme","dark")
    page.goto(base + "/tools/pdf-tools?tool=edit-pdf")
    f = page.frame_locator("iframe")
    expect(f.locator("html")).to_have_attribute("data-toolshub-theme","dark")
    f.locator("#pick").set_input_files(fixture)
    expect(f.locator(".textTarget").first).to_be_visible()
    f.locator("#close").click()
    f.locator("#appearance").select_option("light")
    expect(f.locator("html")).to_have_attribute("data-toolshub-theme","light")
    expect(page.locator("html")).to_have_attribute("data-toolshub-theme","light")
    page.reload()
    expect(page.locator("html")).to_have_attribute("data-toolshub-theme","light")
    page.goto(base + "/tools/pdf-tools?tool=merge-pdf")
    f = page.frame_locator("iframe")
    f.locator("#pick").set_input_files([fixture, fixture])
    expect(f.locator("#totalBytes")).to_contain_text(",")
    page.goto(base + "/tools")
    page.get_by_role("link",name="Merge PDFs",exact=False).click()
    expect(page.frame_locator("iframe").locator("#title")).to_have_text("Merge PDF")
    print(f"PASS {engine}: theme sync and persistence, multilingual file names, German file-size formatting", flush=True)

    for width, height in [(320,568), (390,844), (1440,900)]:
        page.set_viewport_size({"width":width,"height":height})
        for route in ["/","/tools/qr-code-generator","/tools/password-generator","/tools/image-format-converter","/tools/universal-unit-converter","/tools/merge-pdfs"]:
            rsp = page.goto(base+route)
            assert rsp.ok, route
            sw = page.evaluate("document.documentElement.scrollWidth")
            assert sw <= width+1, (route,width,sw)
    page.goto(base+"/tools/universal-unit-converter")
    amount=page.get_by_label("Conversion value")
    amount.fill("1,5")
    expect(amount).to_have_value("1.5")
    page.goto(base+"/tools/password-generator")
    expect(page.get_by_role("switch",name="Exclude Similar Characters")).to_be_checked()
    page.get_by_role("button",name="Generate",exact=True).click()
    password=page.get_by_label("Generated password").input_value()
    assert len(password)>=6 and not set(password).intersection("il1Lo0O")
    print(f"PASS {engine}: six legacy routes reflow at three widths, German decimal entry and password option", flush=True)

    now = int(time.time())
    upstream = {"result":"success","base_code":"USD","rates":{"USD":1,"PKR":280,"EUR":0.9},"time_last_update_unix":now-1800,"time_next_update_unix":now+84600}
    page.route("https://open.er-api.com/v6/latest/USD",lambda route: route.fulfill(json=upstream, headers={"Access-Control-Allow-Origin":"*"}))
    page.goto(base+"/tools/universal-unit-converter")
    page.get_by_placeholder('Search calculators like "Age"').fill("Currency Converter")
    page.get_by_role("button",name="Currency Converter",exact=True).first.click()
    expect(page.get_by_role("link",name="Rates by ExchangeRate-API")).to_be_visible()
    expect(page.get_by_text("Updated",exact=False)).to_be_visible()
    print(f"PASS {engine}: keyless currency rates load and show the source and date", flush=True)
