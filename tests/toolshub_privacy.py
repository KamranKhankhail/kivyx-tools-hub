"""Synthetic PDF and exchange-rate network/storage verification."""
import os
import re
from time import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlparse

import fitz
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
PROXY = os.getenv("TOOLSHUB_BROWSER_PROXY")
RATES = "https://open.er-api.com/v6/latest/USD"
FILE = "synthetic-network-marker-7a5db8"
CONTENT = "SYNTHETIC PDF CONTENT 8C1DF3"
AMOUNT = "764302.84"
markers = (FILE.lower(), CONTENT.lower(), AMOUNT)


def inspect_requests(requests, where):
    for req in requests:
        assert req.method in {"GET", "HEAD"} and req.post_data_buffer is None, (where, req.method)
        info = unquote(req.url + str(req.headers)).lower()
        assert not any(marker in info for marker in markers), (where, "a synthetic marker was sent")
    return sorted({urlparse(req.url).netloc for req in requests if req.url.startswith("http")})


def open_page(browser, path):
    context = browser.new_context(accept_downloads=True, viewport={"width": 1440 if path == "/tools/merge-pdfs" else 390, "height": 900}, locale="en-US")
    requests = []
    context.on("request", lambda req: requests.append(req))
    tab = context.new_page()
    assert tab.goto(BASE + path, wait_until="domcontentloaded").ok
    return context, tab, requests


with TemporaryDirectory(prefix="toolshub-privacy-") as directory, sync_playwright() as pw:
    work = Path(directory)
    files = [work / (FILE + str(n) + ".pdf") for n in (1, 2)]
    for file in files:
        with fitz.open() as pdf:
            pdf.new_page().insert_text((40, 72), CONTENT)
            pdf.save(file)
    launch = {"proxy": {"server": PROXY, "bypass": "127.0.0.1,localhost"}} if PROXY else {}
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                  args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    context, tab, requests = open_page(browser, "/tools/pdf-tools")
    frame = tab.frame_locator('iframe[title="ToolsHub PDF Tools"]')
    expect(frame.get_by_text("PDF files are processed in your browser, without uploading them.", exact=False)).to_be_visible()
    expect(frame.get_by_role("link", name="Privacy policy")).to_have_attribute("href", "/privacy-policy")
    expect(frame.get_by_role("button", name="Favorite Merge PDF")).to_be_visible()
    frame.get_by_label("Appearance").select_option("dark")
    expect(frame.locator("html")).to_have_attribute("data-toolshub-theme", "dark")
    frame.get_by_role("button", name="Favorite Merge PDF").click()
    frame.get_by_role("button", name=re.compile(r"^Merge PDF\b")).click()
    expect(frame.locator("#title")).to_have_text("Merge PDF")
    frame.locator("#pick").set_input_files(files)
    expect(frame.locator("#filelist .filename")).to_have_count(2)
    frame.locator("#go").click()
    with tab.expect_download() as event:
        frame.locator("#out a").click()
    out = work / "workspace-output.pdf"
    event.value.save_as(out)
    with fitz.open(out) as pdf:
        assert len(pdf) == 2 and CONTENT in pdf[0].get_text()
    assert inspect_requests(requests, "PDF workspace") == [urlparse(BASE).netloc]
    state = context.storage_state(indexed_db=True)
    assert not any(marker in str(state).lower() for marker in markers)
    values = frame.locator("html").evaluate("() => Object.fromEntries(Object.entries(localStorage))")
    assert values.get("folioStars") == "[0]"
    assert "dark" in values.values()
    print("PASS PDF workspace: local preferences observed; no synthetic file marker in requests or stored state.", flush=True)
    context.close()

    context, tab, requests = open_page(browser, "/tools/merge-pdfs")
    tab.wait_for_load_state("networkidle")
    tab.locator('input[type="file"]').set_input_files(files)
    expect(tab.get_by_text(files[0].name, exact=True).first).to_be_visible(timeout=25000)
    button = tab.get_by_role("button", name=re.compile(r"^Finish")).first
    with tab.expect_download() as event:
        button.click()
    out = work / "legacy-output.pdf"
    event.value.save_as(out)
    with fitz.open(out) as pdf:
        assert len(pdf) == 2 and CONTENT in pdf[0].get_text()
    print("PASS legacy Merge PDFs: no file marker in requests; hosts:", inspect_requests(requests, "legacy Merge PDFs"), flush=True)
    state = context.storage_state(indexed_db=True)
    assert not any(marker in str(state).lower() for marker in markers)
    context.close()

    context, tab, requests = open_page(browser, "/tools/universal-unit-converter")
    tab.wait_for_load_state("networkidle")
    if os.getenv("TOOLSHUB_VERIFY_LIVE_RATES") != "1":
        now = int(time())
        fixture = {"result": "success", "base_code": "USD", "rates": {"USD": 1, "EUR": .9, "PKR": 280},
                   "time_last_update_unix": now - 1800, "time_next_update_unix": now + 84600}
        tab.route(RATES, lambda route: route.fulfill(json=fixture, headers={"Access-Control-Allow-Origin": "*"}))
    tab.get_by_placeholder('Search calculators like "Age"').fill("Currency Converter")
    with tab.expect_request(RATES) as event:
        tab.get_by_role("button", name="Currency Converter", exact=True).first.click()
    assert event.value.url == RATES and event.value.method == "GET"
    expect(tab.get_by_role("link", name="Rates by ExchangeRate-API")).to_be_visible(timeout=20000)
    expect(tab.get_by_text("Your amount and selected currencies are not sent to the provider.", exact=False)).to_be_visible()
    selects = tab.locator(".th-unit-selects select")
    selects.nth(0).select_option("EUR")
    selects.nth(1).select_option("PKR")
    amount = tab.get_by_label("Conversion value")
    amount.fill(AMOUNT)
    expect(tab.get_by_role("button", name="Copy Result", exact=True)).to_be_visible(timeout=20000)
    assert [r.url for r in requests if urlparse(r.url).netloc == urlparse(RATES).netloc] == [RATES]
    print("PASS currency: one fixed rates request; no amount or selected pair in the query, headers or body.",
          inspect_requests(requests, "currency"), flush=True)
    context.close()
    browser.close()
