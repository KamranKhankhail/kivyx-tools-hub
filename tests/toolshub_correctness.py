"""Focused regression checks for localized conversion and PDF edit continuity."""
import os
from datetime import datetime, timezone
from pathlib import Path
from subprocess import check_output
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from reportlab.pdfgen import canvas

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:3000")
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch = {"executable_path": binary, "args": ["--no-sandbox", "--disable-dev-shm-usage"]}
if proxy := os.getenv("TOOLSHUB_TEST_PROXY"):
    launch["proxy"] = {"server":proxy}
endpoint = "https://open.er-api.com/v6/latest/USD"
now = datetime(2026, 12, 19, 12, tzinfo=timezone.utc)
stamp = int(now.timestamp())
fresh = {"result":"success","base_code":"USD","rates":{"USD":1,"PKR":280,"EUR":0.9},
         "time_last_update_unix":stamp-1200,"time_next_update_unix":stamp+85200}
cors = {"Access-Control-Allow-Origin":"*"}
route = "/tools/universal-unit-converter"

def currency(page):
    assert page.goto(base+route).ok
    page.wait_for_load_state("networkidle")
    page.get_by_placeholder('Search calculators like "Age"').fill("Currency Converter")
    page.get_by_role("button", name="Currency Converter", exact=True).first.click()
    return page.get_by_label("Conversion result")

with sync_playwright() as p, TemporaryDirectory(prefix="toolshub-correctness-") as d:
    browser=p.chromium.launch(**launch)
    for loc, number in [("de-DE","1,5"),("ar-EG","١٫٥")]:
        ctx=browser.new_context(locale=loc)
        page=ctx.new_page()
        page.goto(base+route)
        page.wait_for_load_state("networkidle")
        amount=page.get_by_label("Conversion value")
        out=page.get_by_label("Conversion result")
        amount.fill(number)
        expect(amount).to_have_value("1.5")
        assert any(expected in out.inner_text() for expected in ["0.0015","0,0015","٠٫٠٠١٥"])
        for malformed in ["1-2","1e-","1e309",".","1e-900",""]:
            amount.fill(malformed)
            expect(out).to_have_text("—")
            expect(page.get_by_role("button",name="Copy Result",exact=True)).to_have_count(0)
        amount.fill("1e-3")
        assert out.inner_text()!="—"
        amount.fill("0")
        expect(page.get_by_role("button",name="Copy Result",exact=True)).to_be_visible()
        ctx.close()
    print("PASS German and Arabic decimal input, invalid drafts, exponents, and zero",flush=True)

    ctx=browser.new_context(locale="en-US")
    page=ctx.new_page()
    page.clock.set_fixed_time(now)
    page.route(endpoint,lambda r:r.fulfill(json=fresh,headers=cors))
    result=currency(page)
    pairs=page.locator(".th-unit-selects select")
    amount=page.get_by_label("Conversion value")
    for source,target,inp,expected in [("USD","PKR","10","2,800"),("PKR","USD","2800","10"),("EUR","PKR","90","28,000")]:
        pairs.nth(0).select_option(source)
        pairs.nth(1).select_option(target)
        amount.fill(inp)
        expect(result).to_have_text(expected)
    ctx.close()
    for blocking in ["stale","429"]:
        ctx=browser.new_context(locale="en-US")
        page=ctx.new_page()
        page.clock.set_fixed_time(now)
        if blocking=="stale":
            old={**fresh,"time_last_update_unix":stamp-172800,"time_next_update_unix":stamp-86400}
            page.route(endpoint,lambda r:r.fulfill(json=old,headers=cors))
        else:
            page.route(endpoint,lambda r:r.fulfill(status=429,body="Rate limit",headers=cors))
        result=currency(page)
        page.get_by_label("Conversion value").fill("10")
        expect(result).to_contain_text("unavailable")
        expect(page.get_by_role("button",name="Copy Result",exact=True)).to_have_count(0)
        ctx.close()
    print("PASS USD↔PKR and EUR→PKR, stale and rate-limited feeds",flush=True)

    path=Path(d)/"synthetic.pdf"
    doc=canvas.Canvas(str(path),pagesize=(500,300))
    doc.setFont("Helvetica",24);doc.drawString(40,150,"ORIGINAL CONTENT");doc.save()
    ctx=browser.new_context(color_scheme="light",accept_downloads=True)
    page=ctx.new_page()
    page.goto(base+"/tools/pdf-tools?tool=edit-pdf")
    f=page.frame_locator("iframe")
    f.locator("#pick").set_input_files(path)
    f.locator(".textTarget").first.click()
    draft=f.get_by_role("textbox",name="Edit selected text")
    draft.fill("EDIT SURVIVED")
    page.emulate_media(color_scheme="dark")
    expect(f.locator("html")).to_have_attribute("data-toolshub-theme","dark")
    expect(draft).to_have_value("EDIT SURVIVED")
    f.locator("#apply").click()
    expect(f.locator("#summary")).to_contain_text("1 change")
    with page.expect_download() as handle:
        f.locator("#finish").click()
    out=Path(d)/"verified.pdf"; handle.value.save_as(out)
    content=check_output(["pdftotext",str(out),"-"],text=True)
    assert "EDIT SURVIVED" in content and "ORIGINAL CONTENT" not in content
    print("PASS an unsaved PDF edit survives a theme change and exports correctly",flush=True)
