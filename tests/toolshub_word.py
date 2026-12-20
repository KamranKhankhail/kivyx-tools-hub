"""Exercise the Word-to-PDF conversion and rejected-file state using synthetic DOCX files."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from zipfile import ZipFile, ZIP_DEFLATED
from xml.sax.saxutils import escape

import fitz
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
proxy = os.getenv("TOOLSHUB_BROWSER_PROXY")
launch = {"proxy": {"server": proxy}} if proxy else {}
NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
REJECT = "This file contains tracked changes. In Word, accept or reject them, then save a clean copy and try again."


def text_run(text):
    return '<w:r><w:t xml:space="preserve">' + escape(text) + '</w:t></w:r>'


def fixture(path, paragraph, ns=NS):
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        archive.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        archive.writestr("word/document.xml", f'<w:document xmlns:w="{ns}"><w:body><w:p>{paragraph}</w:p></w:body></w:document>')


with TemporaryDirectory(prefix="toolshub-word-") as directory, sync_playwright() as pw:
    work = Path(directory)
    clean, tracked, accepted, rejected, moved, urdu = [work / f"{name}.docx" for name in
                                                       ("clean", "tracked", "accepted", "rejected", "moved", "urdu")]
    fixture(clean, text_run("SAMPLE INVOICE"))
    fixture(tracked, text_run("Balance: ") + '<w:del w:id="1" w:author="Synthetic"><w:r><w:delText>OLD AMOUNT 100</w:delText></w:r></w:del>' +
            '<w:ins w:id="2" w:author="Synthetic">' + text_run("NEW AMOUNT 200") + '</w:ins>')
    fixture(accepted, text_run("Balance: NEW AMOUNT 200"))
    fixture(rejected, text_run("Balance: OLD AMOUNT 100"), "http://purl.oclc.org/ooxml/wordprocessingml/main")
    fixture(moved, '<w:moveFrom w:id="3" w:author="Synthetic">' + text_run("OLD SECTION") +
            '</w:moveFrom><w:moveTo w:id="4" w:author="Synthetic">' + text_run("NEW SECTION") + '</w:moveTo>')
    fixture(urdu, text_run("Invoice رقم"))
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_BINARY"),
                                  args=["--no-sandbox", "--disable-dev-shm-usage"], **launch)
    tab = browser.new_page(accept_downloads=True, viewport={"width": 390, "height": 844})
    requests = []
    tab.on("request", lambda request: requests.append(request))
    assert tab.goto(base + "/tools/pdf-tools?tool=word-to-pdf", wait_until="domcontentloaded").ok
    frame = tab.frame_locator('iframe[title="ToolsHub PDF Tools"]')
    expect(frame.locator("#title")).to_have_text("Word to PDF", timeout=30000)
    expect(frame.locator("#drop")).to_be_visible()
    link = frame.locator("#out a")

    def select(file):
        frame.locator("#pick").set_input_files(file)
        expect(frame.locator("#filelist .filename")).to_contain_text(file.name)
        expect(link).to_have_count(0)

    def output():
        frame.locator("#go").click()
        expect(link).to_be_visible(timeout=30000)
        with tab.expect_download() as event:
            link.click()
        path = work / "converted.pdf"
        event.value.save_as(path)
        with fitz.open(path) as doc:
            return "".join(page.get_text() for page in doc)

    select(clean)
    expect(frame.locator("#opts")).to_contain_text("Plain text only.")
    assert "SAMPLE INVOICE" in output()
    for sample in [tracked, moved]:
        select(sample)
        expect(frame.locator("#viewer")).to_contain_text(REJECT)
        expect(frame.locator("#viewer")).not_to_contain_text("OLD")
        frame.locator("#go").click()
        expect(frame.locator("#status")).to_contain_text(REJECT)
        expect(link).to_have_count(0)
    for sample, visible, absent in [(accepted, "NEW AMOUNT 200", "OLD AMOUNT 100"),
                                    (rejected, "OLD AMOUNT 100", "NEW AMOUNT 200")]:
        select(sample)
        text = output()
        assert visible in text and absent not in text, text
    select(urdu)
    frame.locator("#go").click()
    expect(frame.locator("#status")).to_contain_text("Use Word’s own PDF export")
    expect(link).to_have_count(0)
    assert not [r.url for r in requests if r.method not in {"GET", "HEAD"}], "Unexpected upload"
    assert not [r.url for r in requests if r.url.startswith("http") and urlparse(r.url).netloc != urlparse(base).netloc]
    print("PASS: clean, accepted and rejected versions, blocked revisions and Urdu, no stale download or upload.", flush=True)
    browser.close()
