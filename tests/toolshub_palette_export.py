"""Verify actual palette downloads with the independent nsfmc/swatch reader.

Install the reader as a test dependency (swatch 0.4.0, github.com/nsfmc/swatch).
Set ASE_CONTROL to its tests/single white swatch in folder.ase file.
"""
import os
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlparse

import swatch
from PIL import Image
from playwright.sync_api import expect, sync_playwright

base = os.getenv("TOOLSHUB_URL", "http://127.0.0.1:4141")
route = "/tools/nature-color-palette?palette=Earthy%20Brown"
colors = ["#494006", "#4C121B", "#D4850B", "#402F05", "#7D0C0C"]
launch = {}
if binary := os.getenv("CHROMIUM_BINARY"):
    launch.update(executable_path=binary, args=["--no-sandbox", "--disable-dev-shm-usage"])
if proxy := os.getenv("TOOLSHUB_BROWSER_PROXY"):
    launch["proxy"] = {"server": proxy, "bypass": "localhost,127.0.0.1"}

def check_ase(path, name, expected):
    raw = path.read_bytes()
    assert struct.unpack_from(">4sHHI", raw) == (b"ASEF", 1, 0, len(expected) + 2)
    offset = 12
    for block_type in [0xC001, *([0x0001] * len(expected)), 0xC002]:
        kind, size = struct.unpack_from(">HI", raw, offset)
        assert kind == block_type
        if kind == 0xC002:
            assert size == 0
        else:
            (units,) = struct.unpack_from(">H", raw, offset + 6)
            assert units > 0
            assert size == 2 + units * 2 + (18 if kind == 1 else 0)
            assert raw[offset + 6 + 2 * units:offset + 8 + 2 * units] == b"\x00\x00"
        offset += 6 + size
    assert offset == len(raw)
    groups = swatch.parse(path)
    assert len(groups) == 1 and groups[0]["name"] == name and groups[0]["type"] == "Color Group"
    actual = groups[0]["swatches"]
    assert [c["name"] for c in actual] == expected
    for color, hexcode in zip(actual, expected):
        assert color["type"] == "Process" and color["data"]["mode"] == "RGB"
        assert [round(255 * v) for v in color["data"]["values"]] == [
            int(hexcode[i:i+2],16) for i in (1,3,5)
        ]

if control := os.getenv("ASE_CONTROL"):
    parsed = swatch.parse(control)
    assert parsed[0]["name"] == "Whitefolder"
    assert parsed[0]["swatches"][0]["data"]["values"] == [1.0, 1.0, 1.0]
    print("PASS independent reader known-good fixture", flush=True)

with TemporaryDirectory() as tmp:
    path = Path(tmp) / "unicode.ase"
    subprocess.run(["node", "--input-type=module", "-e", """
        import {writeFileSync} from "node:fs";
        import {writeAse} from "./src/app/tools/nature-color-palette/_components/writeAse.mjs";
        writeFileSync(process.argv[1], writeAse({
            paletteName: "قدرت · 日本語 · 👋", colorPalette: ["#000000","#FFFFFF","#0123AB"]
        }));
    """, str(path)], check=True)
    check_ase(path, "قدرت · 日本語 · 👋", ["#000000", "#FFFFFF", "#0123AB"])
    print("PASS UTF-16 group and RGB boundary values", flush=True)

with sync_playwright() as p:
    browser = p.chromium.launch(**launch)
    for width, theme, locale in [(390, "dark", "de-DE"), (1440, "light", "ar-EG")]:
        ctx = browser.new_context(viewport={"width": width, "height": 1000},
            color_scheme=theme, locale=locale, accept_downloads=True,
            permissions=["clipboard-read", "clipboard-write"])
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        assert page.goto(base + route).ok
        with page.expect_download() as event:
            page.get_by_role("button", name="Download Palette .ASE", exact=True).click()
        d = event.value
        assert d.suggested_filename == "Earthy_Brown.ase"
        check_ase(d.path(), "Earthy Brown", colors)
        with page.expect_download() as event:
            page.get_by_role("button", name="Download PNG", exact=True).click()
        png = event.value
        assert png.suggested_filename.endswith(".png")
        with Image.open(png.path()) as img:
            assert img.format == "PNG" and img.width > 200 and img.height > 100
            rgb = img.convert("RGB")
            for color in colors:
                target = tuple(int(color[i:i+2],16) for i in (1,3,5))
                assert target in set(rgb.getdata()), color
        page.get_by_text(colors[0], exact=True).click()
        expect(page.get_by_text("Color copied!", exact=True)).to_be_visible()
        assert page.evaluate("navigator.clipboard.readText()") == colors[0]
        page.get_by_role("button", name="Copy All Colors", exact=True).click()
        expect(page.get_by_text("All colors copied!", exact=True)).to_be_visible()
        assert page.evaluate("navigator.clipboard.readText()") == ", ".join(colors)
        page.get_by_role("button", name="Share This Palette", exact=True).click()
        page.get_by_role("menuitem", name="Copy Share Link", exact=True).click()
        expect(page.get_by_text("Share link copied to clipboard!", exact=True)).to_be_visible()
        share = page.evaluate("navigator.clipboard.readText()")
        assert parse_qs(urlparse(share).query) == {"palette": ["Earthy Brown"]}
        assert page.goto(share).ok
        expect(page.get_by_role("button", name="Download Palette .ASE", exact=True)).to_be_visible()
        page.evaluate("""() => Object.defineProperty(navigator.clipboard, "writeText", {
            configurable: true, value: () => Promise.reject(new Error("Clipboard blocked"))
        })""")
        page.get_by_role("button", name="Copy All Colors", exact=True).click()
        expect(page.get_by_text("Could not copy to clipboard.", exact=False)).to_be_visible()
        assert page.get_by_text("All colors copied!", exact=True).count() == 0
        assert not errors, errors
        ctx.close()
        print(f"PASS live-style browser {width}px {theme} {locale}: ASE, PNG, share, clipboard", flush=True)
