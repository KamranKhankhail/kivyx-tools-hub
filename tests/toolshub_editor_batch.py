"""Synthetic document only: batch edits, review, metadata, and original copy."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timezone
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
engine = os.getenv("TOOLSHUB_BROWSER_ENGINE", "chromium")
launch = {}
if engine == "chromium":
    launch.update(executable_path=os.getenv("CHROMIUM_BINARY"),
                  args=["--no-sandbox", "--disable-dev-shm-usage"])
elif binary := os.getenv("WEBKIT_BINARY"):
    launch["executable_path"] = binary
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

def fixture():
    # Minimal independent PDF 1.4: two pages, four editable rows, ordinary
    # original authoring info, XMP source history, and a custom property.
    xmp = b'''<?xpacket begin="" id="synthetic"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#" xmlns:demo="https://example.invalid/synthetic/"><demo:Project>Workshop fixture</demo:Project>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Workshop notes</rdf:li><rdf:li xml:lang="de">Werkstatt</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>Example Author</rdf:li></rdf:Seq></dc:creator><pdf:Producer>Example PDF generator</pdf:Producer>
<xmp:CreateDate>2024-09-19T12:00:00Z</xmp:CreateDate><xmp:ModifyDate>2024-09-19T12:00:00Z</xmp:ModifyDate>
<xmpMM:History><rdf:Seq><rdf:li rdf:parseType="Resource"><stEvt:action>created</stEvt:action><stEvt:when>2024-09-19T12:00:00Z</stEvt:when></rdf:li></rdf:Seq></xmpMM:History>
</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'''
    def stream(data, extra=b""):
        return b"<< /Length "+str(len(data)).encode()+b" "+extra+b" >>\nstream\n"+data+b"\nendstream"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R /Metadata 9 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 8 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>",
        stream(b"BT /F1 18 Tf 1 0 0 1 25 230 Tm (Draft notes) Tj 1 0 0 1 25 165 Tm (Meeting agenda) Tj /F2 22 Tf 1 0 0 1 25 100 Tm (Review plan) Tj ET"),
        stream(b"BT /F1 18 Tf 1 0 0 1 25 230 Tm (Page two) Tj 1 0 0 1 25 165 Tm (Keep this line) Tj ET"),
        stream(xmp,b"/Type /Metadata /Subtype /XML"),
        b"<< /Title (Workshop notes) /Author (Example Author) /Subject (Ordinary test document) /Keywords (workshop notes) /Creator (Example authoring tool) /Producer (Example PDF generator) /CreationDate (D:20240919120000Z) /ModDate (D:20240919120000Z) /CustomSource (SOURCE PROPERTY) >>",
    ]
    pdf=b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
    offsets=[0]
    for idx,obj in enumerate(objects,1):
        offsets.append(len(pdf));pdf+=f"{idx} 0 obj\n".encode()+obj+b"\nendobj\n"
    xref=len(pdf)
    pdf+=f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    pdf+=b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:])
    pdf+=f"trailer\n<< /Size {len(offsets)} /Root 1 0 R /Info 10 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return pdf

def inspect_output(frame, output):
    # Independently reopen bytes in the PDF.js reader (not PDF-lib writer).
    return frame.evaluate("""async bytes => {
      const lib = await import('/pdf-studio/pdf.mjs');
      lib.GlobalWorkerOptions.workerSrc='/pdf-studio/pdf.worker.mjs';
      const pdf=await lib.getDocument({data:Uint8Array.from(bytes),isEvalSupported:false,useSystemFonts:true,useWasm:false}).promise;
      try {
        const result=await pdf.getMetadata(),pages=[];
        for(let i=1;i<=pdf.numPages;i++){
          const pg=await pdf.getPage(i),r=pg.streamTextContent().getReader(),chunks=[];
          try {for(;;){const item=await r.read();if(item.done)break;chunks.push(...item.value.items.map(x=>x.str))}}
          finally {r.releaseLock()}
          pages.push(chunks.join(' '));
        }
        return {info:result.info,xmp:result.metadata?.getRaw(),pages};
      }finally{await pdf.destroy()}
    }""", list(output))

def ready(frame):
    expect(frame.locator("#help")).to_contain_text("Select any outlined text", timeout=20000)

def download(page, action):
    with page.expect_download(timeout=25000) as event: action()
    return Path(event.value.path()).read_bytes()

with TemporaryDirectory(prefix="toolshub-editor-batch-") as temp, sync_playwright() as pw:
    pdf = fixture()
    source = Path(temp)/"workshop.pdf"
    source.write_bytes(pdf)
    browser = getattr(pw, engine).launch(**launch)
    for width, theme in [(320,"light"),(390,"dark"),(1440,"light")]:
        page=browser.new_page(viewport={"width":width,"height":844},
                              has_touch=width<500,color_scheme=theme,accept_downloads=True)
        errors=[];uploads=[]
        page.on("pageerror", lambda e:errors.append(str(e)))
        page.on("request", lambda r:uploads.append(r.url) if r.method in ("POST","PUT","PATCH") else None)
        assert page.goto(base+"/tools/pdf-tools?tool=edit-pdf",wait_until="networkidle").ok
        frame=page.frame_locator("iframe")
        actual=page.locator("iframe").element_handle().content_frame()
        expect(frame.locator("#title")).to_have_text("Edit PDF")
        frame.locator("#pick").set_input_files(source)
        ready(frame)
        expect(frame.locator(".textTarget")).to_have_count(3)
        assert download(page,lambda:frame.locator("#originalCopy").click())==pdf

        first=frame.get_by_role("button",name="Edit Draft notes",exact=True)
        second=frame.get_by_role("button",name="Edit Meeting agenda",exact=True)
        first.click()
        entry=frame.get_by_role("textbox",name="Edit selected text")
        expect(entry).to_have_value("Draft notes")
        entry.fill("Draft notes updated")
        expect(frame.locator("#fontStatus")).to_contain_text("Source:")
        # A different glyph in this synthetic source discloses fallback.
        entry.fill("Draft notes: Z")
        expect(frame.locator("#fontStatus")).to_contain_text("Some glyphs unavailable")
        entry.fill("Revised notes")
        second.click() # no Done/Apply
        expect(entry).to_have_value("Meeting agenda")
        expect(frame.locator("#summary")).to_contain_text("1 change")
        entry.fill("Session agenda")
        frame.locator("#next").click() # auto commit second, navigate
        ready(frame)
        expect(frame.locator("#current")).to_have_value("2")
        expect(frame.locator("#summary")).to_contain_text("2 changes")
        frame.get_by_role("button",name="Edit Page two",exact=True).click()
        entry.fill("Page revised")
        # Save auto-commits the third edit, keeps original untouched.
        output=download(page,lambda:frame.locator("#finish").click())
        expect(frame.locator("#summary")).to_contain_text("3 changes across 2 pages")
        data=inspect_output(actual,output)
        assert [" ".join(text.split()) for text in data["pages"]]==["Revised notes Session agenda Review plan","Page revised Keep this line"],data["pages"]
        info=data["info"]
        assert info["Title"]=="Workshop notes" and info["Author"]=="Example Author",info
        assert info["Creator"]=="Example authoring tool" and info["CreationDate"]=="D:20240919120000Z",info
        assert info["Producer"]=="ToolsHub PDF Editor" and info["ModDate"]!="D:20240919120000Z",info
        assert "ToolsHub PDF Editor" in data["xmp"] and "created" in data["xmp"] and "edited" in data["xmp"] and "Workshop fixture" in data["xmp"] and "Werkstatt" in data["xmp"],data["xmp"]
        assert download(page,lambda:frame.locator("#originalCopy").click())==pdf

        # Undo and redo work after automatic commits. Cancel is not an edit.
        frame.locator("#undo").click()
        ready(frame)
        expect(frame.locator("#summary")).to_contain_text("2 changes")
        frame.locator("#redo").click()
        ready(frame)
        expect(frame.locator("#summary")).to_contain_text("3 changes")
        frame.get_by_role("button",name="Edit Page revised",exact=True).click()
        entry.fill("unsupported 🦄")
        frame.get_by_role("button",name="Edit Keep this line",exact=True).click()
        expect(frame.locator("#help")).to_contain_text("cannot encode")
        expect(entry).to_have_value("unsupported 🦄")
        expect(entry).to_be_focused()
        expect(frame.locator("#summary")).to_contain_text("3 changes")
        entry.fill("cancelled draft")
        frame.locator("#cancelEdit").click()
        expect(entry).to_have_count(0)
        expect(frame.locator("#summary")).to_contain_text("3 changes")

        frame.locator("#metaToggle").click()
        expect(frame.locator("#editorMetadata")).to_be_visible()
        frame.locator("#editorMetadata summary").click()
        expect(frame.locator("#metaInspect")).to_contain_text("CustomSource")
        expect(frame.locator("#metaInspect")).to_contain_text("Example PDF generator")
        expect(frame.locator("#metaInspect")).to_contain_text("Raw XMP packet")
        expect(frame.locator("#editMetaAuthor")).to_have_value("Example Author")
        frame.locator("#editMetaTitle").fill("Workshop revision")
        output=download(page,lambda:frame.locator("#finish").click())
        data=inspect_output(actual,output)
        assert data["info"]["Title"]=="Workshop revision" and data["info"]["Producer"]=="ToolsHub PDF Editor",data
        assert "Workshop revision" in data["xmp"]
        frame.locator("#metaKeep").uncheck()
        output=download(page,lambda:frame.locator("#finish").click())
        data=inspect_output(actual,output)
        assert not data["info"].get("Author") and not data["info"].get("Title"),data
        assert data["info"]["Producer"]=="ToolsHub PDF Editor" and data["info"]["CreationDate"]=="D:20240919120000Z",data
        assert "Example Author" not in data["xmp"] and "edited" in data["xmp"],data["xmp"]
        # No horizontal overflow in editor controls, never upload input bytes.
        assert actual.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
        assert not errors, errors
        assert not uploads, uploads
        print(f"PASS {engine} {width}px {theme}: batch text, final draft, original bytes, undo/redo, source/edited metadata, privacy",flush=True)
        page.close()
    page=browser.new_page(viewport={"width":1280,"height":900},accept_downloads=True)
    assert page.goto(base+"/tools/pdf-tools?tool=edit-metadata",wait_until="networkidle").ok
    frame=page.frame_locator("iframe")
    actual=page.locator("iframe").element_handle().content_frame()
    expect(frame.locator("#title")).to_have_text("Edit metadata")
    frame.locator("#pick").set_input_files(source)
    expect(frame.locator("#meta")).to_have_value("Workshop notes")
    expect(frame.locator("#keywords")).to_have_value("workshop notes")
    frame.locator("#meta").fill("Metadata-only revision")
    frame.locator("#keywords").fill("notes revised")
    frame.locator("#go").click()
    expect(frame.locator("#out a.download")).to_be_visible(timeout=20000)
    out=download(page,lambda:frame.locator("#out a.download").click())
    info=inspect_output(actual,out)["info"]
    assert info["Title"]=="Metadata-only revision" and info["Keywords"]=="notes revised",info
    assert info["Producer"]=="ToolsHub PDF Editor",info
    page.close()
    page=browser.new_page(viewport={"width":1280,"height":900},accept_downloads=True)
    assert page.goto(base+"/tools/pdf-tools?tool=clear-metadata",wait_until="networkidle").ok
    frame=page.frame_locator("iframe")
    actual=page.locator("iframe").element_handle().content_frame()
    expect(frame.locator("#title")).to_have_text("Clear metadata")
    frame.locator("#pick").set_input_files(source)
    expect(frame.locator("#go")).to_be_enabled(timeout=20000)
    frame.locator("#go").click()
    expect(frame.locator("#out a.download")).to_be_visible(timeout=20000)
    out=download(page,lambda:frame.locator("#out a.download").click())
    data=inspect_output(actual,out)
    assert not data["info"].get("Title") and not data["info"].get("Author"),data
    assert data["info"]["Producer"]=="ToolsHub PDF Editor"
    assert data["info"]["Creator"]=="Example authoring tool"
    assert data["info"]["CreationDate"]=="D:20240919120000Z"
    assert "created" in data["xmp"] and "edited" in data["xmp"] and "Workshop fixture" in data["xmp"]
    page.close()
    print(f"PASS {engine}: standalone metadata editor and descriptive clearing record revisions",flush=True)
    page=browser.new_page(viewport={"width":1280,"height":900})
    assert page.goto(base+"/tools/pdf-tools?tool=pdf-details",wait_until="networkidle").ok
    frame=page.frame_locator("iframe")
    expect(frame.locator("#title")).to_have_text("PDF details")
    frame.locator("#pick").set_input_files(source)
    expect(frame.locator("#go")).to_be_enabled(timeout=20000)
    frame.locator("#go").click()
    report=frame.locator("#out pre")
    expect(report).to_contain_text("CustomSource",timeout=20000)
    expect(report).to_contain_text("Raw XMP packet")
    expect(report).to_contain_text("Page dimensions")
    page.close()
    print(f"PASS {engine}: full readable source metadata inspector",flush=True)
    browser.close()
