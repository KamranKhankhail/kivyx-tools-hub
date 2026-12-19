"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, FileText, Image, Wrench, Search } from "lucide-react";
import styles from "./directory.module.css";

const tools = [
  ["PDF", "Edit PDF", "Edit existing text, save and reopen the result.", "pdf-tools?tool=edit-pdf", "document text annotation"],
  ["PDF", "Merge PDFs", "Combine documents in the order you choose.", "merge-pdfs", "join combine"],
  ["PDF", "Compress PDF", "Make documents smaller for upload or email.", "pdf-tools?tool=compress-pdf", "reduce file size"],
  ["PDF", "Split PDFs", "Export selected pages as separate files.", "split-pdfs", "extract separate"],
  ["PDF", "Rotate PDF pages", "Turn pages to the correct orientation.", "rotate-pdf-pages", "spin"],
  ["PDF", "Delete PDF pages", "Remove unwanted pages from a document.", "delete-pdf-pages", "remove"],
  ["PDF", "OCR PDF", "Recognize English text in scanned documents.", "pdf-tools?tool=ocr-pdf", "recognize scan text"],
  ["PDF", "All PDF tools", "Explore the full editing, organizing and conversion workspace.", "pdf-tools", "form flatten watermark signature redact convert office word"],
  ["Images", "Image format converter", "Convert between common image formats.", "image-format-converter", "jpeg jpg png webp gif"],
  ["Images", "Image compressor", "Reduce image file sizes in batches.", "image-compressor", "optimize jpeg webp png"],
  ["Utilities", "QR code generator", "Create QR codes for links, text or Wi-Fi.", "qr-code-generator", "qrcode barcode"],
  ["Utilities", "Password generator", "Generate strong passwords for your accounts.", "password-generator", "random secure generator"],
  ["Utilities", "Unit converter", "Convert length, weight, temperature and more.", "universal-unit-converter", "measurement calculate"],
  ["Utilities", "Nature color palettes", "Find palettes and color combinations for design.", "nature-color-palette", "colour hex picker"],
];
const icons = {PDF: FileText, Images: Image, Utilities: Wrench};
const groups = ["All", ...Object.keys(icons)];
export default function Directory({initialSearch}) {
  const [query, setQuery] = useState(initialSearch);
  const [group, setGroup] = useState("All");
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = tools.filter(([category,name,description,,keywords]) => (group === "All" || category === group) &&
    words.every(word => [category,name,description,keywords].join(" ").toLowerCase().includes(word)));
  return <main className={styles.main}>
    <header className={styles.hero}>
      <p className={styles.kicker}>THE TOOL DIRECTORY</p>
      <h1>The right tool, right away.</h1>
      <p>Find everyday tools for documents, images and quick tasks. No account needed.</p>
      <label className={styles.search}><Search aria-hidden size={21}/>
        <input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Try “merge PDF” or “QR code”" aria-label="Search tools"/>
      </label>
    </header>
    <div className={styles.controls}>
      <div className={styles.filters} role="group" aria-label="Tool category">{groups.map(g=><button key={g} type="button" aria-pressed={g===group} onClick={()=>setGroup(g)}>{g}</button>)}</div>
      <span role="status">{matches.length} {matches.length===1 ? "tool" : "tools"}</span>
    </div>
    <div className={styles.grid}>{matches.map(([category,name,description,path])=>{
      const Icon=icons[category];
      return <Link key={path} className={styles.card} href={"/tools/"+path}>
        <span className={styles.tile}><Icon aria-hidden size={21}/></span>
        <ArrowUpRight className={styles.arrow} aria-hidden size={19}/>
        <span className={styles.category}>{category}</span>
        <h2>{name}</h2><p>{description}</p>
      </Link>;
    })}</div>
    {!matches.length && <div className={styles.empty}><p>No tools match that search.</p><button type="button" onClick={()=>{setQuery("");setGroup("All")}}>Clear filters</button></div>}
  </main>;
}
