"""Exercise storage and unchanged bandwidth in a production build or live site."""
import os

from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

with sync_playwright() as p:
    browser = p.chromium.launch(**launch)
    for width, locale, scheme in [(320, "en-US", "light"), (390, "de-DE", "dark"),
                                  (1440, "ar-EG", "light")]:
        context = browser.new_context(
            viewport={"width": width, "height": 850}, locale=locale, color_scheme=scheme,
            permissions=["clipboard-read", "clipboard-write"])
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        response = page.goto(base + "/tools/universal-unit-converter")
        assert response.ok
        group = page.get_by_role("button", name="Digital & Computer Converters", exact=True)
        storage = page.get_by_role("button", name="Data Storage", exact=True)
        for _ in range(16):
            if storage.is_visible():
                break
            group.click()
            page.wait_for_timeout(250)
        storage.click()
        amount = page.get_by_label("Conversion value")
        picker = page.locator("select")
        result = page.get_by_label("Conversion result")
        copy = page.get_by_role("button", name="Copy Result")

        def convert(raw, source, target):
            picker.nth(0).select_option(label=source)
            picker.nth(1).select_option(label=target)
            amount.fill(raw)

        def exact_bytes(raw, source, expected):
            convert(raw, source, "Byte (B)")
            localized = page.evaluate("(v) => BigInt(v).toLocaleString()", expected)
            expect(result).to_have_text(localized)
            copy.click()
            assert page.evaluate("navigator.clipboard.readText()") == expected + " Byte (B)"

        exact_bytes("1", "Gigabyte (GB)", "1000000000")
        exact_bytes("1", "Gibibyte (GiB)", "1073741824")
        exact_bytes("1", "Exabyte (EB)", "1000000000000000000")
        exact_bytes("1", "Exbibyte (EiB)", "1152921504606846976")
        exact_bytes("9007199254740993", "Byte (B)", "9007199254740993")
        localized_input = {"en-US": "1.5", "de-DE": "1,5", "ar-EG": "١٫٥"}[locale]
        exact_bytes(localized_input, "Gigabyte (GB)", "1500000000")
        exact_bytes("-1.25e2", "Kilobyte (kB)", "-125000")
        convert("4", "Terabyte (TB)", "Tebibyte (TiB)")
        localized = page.evaluate("Number(3.63797881).toLocaleString(undefined, {maximumSignificantDigits:9})")
        expect(result).to_have_text("≈ " + localized)
        copy.click()
        assert page.evaluate("navigator.clipboard.readText()") == "≈ 3.63797881 Tebibyte (TiB)"
        convert("1", "Byte (B)", "Bit (b)")
        expect(result).to_have_text(page.evaluate("Number(8).toLocaleString()"))
        labels = picker.nth(0).locator("option").all_text_contents()
        assert len(labels) == len(set(labels))
        assert labels == picker.nth(1).locator("option").all_text_contents()
        for unit in labels:
            picker.nth(0).select_option(label=unit)
            expect(result).not_to_have_text("Invalid units for conversion")
        for raw in ("1-2", "1e999", ""):
            amount.fill(raw)
            expect(result).to_have_text("—")
            expect(copy).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        page.get_by_role("button", name="Data Transfer Rate", exact=True).click()
        convert("8", "Megabit per second (Mbps)", "Megabyte per second (MBps)")
        expect(result).to_have_text(page.evaluate("Number(1).toLocaleString()"))
        assert not errors, errors
        context.close()
        print(f"PASS storage units, clipboard, locale and unchanged bandwidth: {width}px {locale} {scheme}", flush=True)
