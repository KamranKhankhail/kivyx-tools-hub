"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, FileText, Image, Wrench, Search } from "lucide-react";
import { Appearance } from "./Appearance";
import styles from "./directory.module.css";
import { pdfToolCatalog, pdfToolSlug } from "../../../public/pdf-studio/catalog.mjs";

const tools = [
  ["PDF", "Edit PDF", "Edit existing text, save and reopen the result.", "pdf-tools?tool=edit-pdf", "document text annotation"],
  ["PDF", "Merge PDFs", "Combine documents in the order you choose.", "pdf-tools?tool=merge-pdf", "join combine"],
  ["PDF", "Compress PDF", "Make documents smaller for upload or email.", "pdf-tools?tool=compress-pdf", "reduce file size"],
  ["PDF", "Split PDFs", "Export selected pages as separate files.", "split-pdfs", "extract separate"],
  ["PDF", "Rotate PDF pages", "Turn pages to the correct orientation.", "rotate-pdf-pages", "spin"],
  ["PDF", "Delete PDF pages", "Remove unwanted pages from a document.", "delete-pdf-pages", "remove"],
  ["PDF", "OCR PDF", "Recognize English text in scanned documents.", "pdf-tools?tool=ocr-pdf", "recognize scan text"],
  ["PDF", "Protect PDF", "Encrypt a copy with a new password.", "pdf-tools?tool=protect-pdf", "secure password aes"],
  ["PDF", "Unlock PDF", "Open with your password and export a flattened copy.", "pdf-tools?tool=unlock-pdf", "password decrypt"],
  ["PDF", "Digital signature", "Sign a PDF with your RSA certificate and key.", "pdf-tools?tool=digital-signature", "sign pem certificate"],
  ["PDF", "All PDF tools", "Explore the full editing, organizing and conversion workspace.", "pdf-tools", "browse workspace catalog"],
  ["Images", "Image format converter", "Convert between common image formats.", "image-format-converter", "jpeg jpg png webp gif"],
  ["Images", "Image compressor", "Reduce image file sizes in batches.", "image-compressor", "optimize jpeg webp png"],
  ["Utilities", "QR code generator", "Create QR codes for links, text or Wi-Fi.", "qr-code-generator", "qrcode barcode"],
  ["Utilities", "Password generator", "Generate strong passwords for your accounts.", "password-generator", "random secure generator"],
  ["Utilities", "Unit converter", "Convert length, weight, temperature and more.", "universal-unit-converter", "measurement calculate"],
  ["Utilities", "Nature color palettes", "Find palettes and color combinations for design.", "nature-color-palette", "colour hex picker"],
];
const legacyPdfAliases = {
  "split-pdfs": "split-pdf",
  "rotate-pdf-pages": "rotate-pdf",
  "delete-pdf-pages": "remove-pages",
};
const workspaceBySlug = new Map(pdfToolCatalog.map(([name, description]) =>
  [pdfToolSlug(name), { name, description }]));
const featuredSlugs = new Set(tools.filter(([category]) => category === "PDF").map(([, , , path]) =>
  legacyPdfAliases[path] ?? path.split("?tool=")[1]));
const additionalPdfTools = [...workspaceBySlug].filter(([slug]) => !featuredSlugs.has(slug));

const icons = {PDF: FileText, Images: Image, Utilities: Wrench};
const groups = ["All", ...Object.keys(icons)];
const urTools = [
  ["پی ڈی ایف میں ترمیم", "موجودہ متن بدلیں، فائل محفوظ کریں اور دوبارہ کھولیں۔"],
  ["پی ڈی ایف فائلیں جوڑیں", "اپنی منتخب ترتیب میں دستاویزات کو ایک فائل میں جوڑیں۔"],
  ["پی ڈی ایف کا سائز کم کریں", "اپ لوڈ یا ای میل کے لیے فائل چھوٹی کریں۔"],
  ["پی ڈی ایف تقسیم کریں", "منتخب صفحات الگ فائلوں میں محفوظ کریں۔"],
  ["پی ڈی ایف کے صفحات گھمائیں", "صفحات کو درست رخ پر لائیں۔"],
  ["پی ڈی ایف کے صفحات حذف کریں", "دستاویز سے غیر ضروری صفحات نکالیں۔"],
  ["اسکین سے متن نکالیں", "اسکین شدہ دستاویز میں انگریزی متن پہچانیں۔"],
  ["پی ڈی ایف محفوظ کریں", "نئے پاس ورڈ سے فائل کی ایک نقل محفوظ کریں۔"],
  ["پی ڈی ایف کا لاک کھولیں", "پاس ورڈ سے فائل کھولیں اور صفحات کی تصویری نقل بنائیں۔"],
  ["ڈیجیٹل دستخط", "اپنے آر ایس اے سرٹیفکیٹ اور کلید سے پی ڈی ایف پر دستخط کریں۔"],
  ["پی ڈی ایف کے تمام ٹولز", "ترمیم، ترتیب اور تبدیلی کے تمام ٹولز دیکھیں۔"],
  ["تصویر کا فارمیٹ بدلیں", "تصویروں کو عام فائل فارمیٹس میں تبدیل کریں۔"],
  ["تصویر کا سائز کم کریں", "ایک ساتھ کئی تصویری فائلوں کا سائز کم کریں۔"],
  ["کیو آر کوڈ بنائیں", "لنک، متن یا وائی فائی کے لیے کیو آر کوڈ بنائیں۔"],
  ["پاس ورڈ بنائیں", "اکاؤنٹس کے لیے مضبوط پاس ورڈ بنائیں۔"],
  ["اکائیاں تبدیل کریں", "لمبائی، وزن، درجۂ حرارت اور دوسری اکائیاں تبدیل کریں۔"],
  ["قدرتی رنگوں کے مجموعے", "ڈیزائن کے لیے رنگوں کے خوبصورت مجموعے تلاش کریں۔"],
];
const messages = {
  en: {kicker:"THE TOOL DIRECTORY",title:"The right tool, right away.",intro:"Find everyday tools for documents, images and quick tasks. No account needed.",search:"Search tools",placeholder:"Try “merge PDF” or “QR code”",filter:"Tool category",none:"No tools match that search.",clear:"Clear filters",language:"Directory language",labels:{All:"All", PDF:"PDF", Images:"Images", Utilities:"Utilities"},theme:{label:"Appearance",system:"System",light:"Light",dark:"Dark"}},
  ur: {kicker:"ٹولز کی فہرست",title:"ضرورت کا ٹول فوراً پائیں۔",intro:"دستاویزات، تصویروں اور روزمرہ کے کاموں کے لیے ٹولز۔ اکاؤنٹ کی ضرورت نہیں۔",search:"ٹولز تلاش کریں",placeholder:"مثلاً پی ڈی ایف جوڑیں یا کیو آر کوڈ",filter:"ٹولز کی قسم",none:"اس تلاش سے کوئی ٹول نہیں ملا۔",clear:"فلٹر ختم کریں",language:"فہرست کی زبان",labels:{All:"سب", PDF:"پی ڈی ایف", Images:"تصویریں", Utilities:"روزمرہ ٹولز"},theme:{label:"ظاہری انداز",system:"سسٹم کے مطابق",light:"روشن",dark:"گہرا"}},
};
const fold = (s, lang) => s.normalize("NFKD").toLocaleLowerCase(lang).replace(/\p{M}/gu, "");
export default function Directory({initialSearch, initialLocale}) {
  const [query, setQuery] = useState(initialSearch);
  const [locale, setLocale] = useState(initialLocale);
  const [group, setGroup] = useState("All");
  const m=messages[locale];
  const searchTerm = fold(query, locale).trim();
  const words = searchTerm.split(/\s+/).filter(Boolean);
  function makeCard(category, name, label, summary, path, keywords = "", lang = locale) {
    const title = fold(label, locale);
    const englishTitle = fold(name, locale);
    const search = fold([category, m.labels[category], name, label, summary, keywords].join(" "), locale);
    const rank = [title, englishTitle].includes(searchTerm) ? 0 :
      (title.includes(searchTerm) || englishTitle.includes(searchTerm) ? 1 :
        words.every(word => title.includes(word) || englishTitle.includes(word)) ? 2 : 3);
    return { category, label, summary, path, lang, search, rank };
  }
  const featured = tools.map(([category, name, description, path, keywords], i) => {
    const [label, summary] = locale === "ur" ? urTools[i] : [name, description];
    const equivalent = workspaceBySlug.get(legacyPdfAliases[path] ?? path.split("?tool=")[1]);
    return makeCard(category, name, label, summary, path,
      [description, keywords, equivalent?.name, equivalent?.description].filter(Boolean).join(" "));
  });
  const workspaceMatches = words.length ? additionalPdfTools.map(([slug, {name, description}]) =>
    makeCard("PDF", name, name, description, "pdf-tools?tool=" + slug, "", "en")) : [];
  const matches = [...featured, ...workspaceMatches].filter(t =>
    (group === "All" || t.category === group) && words.every(word => t.search.includes(word)));
  if (words.length) matches.sort((a, b) => a.rank - b.rank);

  function replaceParameter(name, value) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
  }
  function changeLocale(next) {
    setLocale(next);
    replaceParameter("lang", next === "en" ? "" : next);
  }
  function changeQuery(next) {
    setQuery(next);
    replaceParameter("search", next.trim());
  }
  // A full navigation gives browser Back a fresh, URL-backed directory state.
  // WebKit can try to hydrate a stale directory after a client transition and reload.
  const CardLink = words.length ? "a" : Link;
  function cardHref(path) {
    if (path !== "pdf-tools" && !path.startsWith("pdf-tools?")) return "/tools/" + path;
    // The catalogue's search is separate from the PDF workspace's own search.
    const params = new URLSearchParams(path.split("?")[1]);
    if (locale === "ur") params.set("directoryLang", "ur");
    if (query.trim()) params.set("directorySearch", query.trim().slice(0, 120));
    return "/tools/pdf-tools" + (params.size ? "?" + params.toString() : "");
  }
  const number = new Intl.NumberFormat(locale).format(matches.length);
  return <main className={`th-experience ${styles.main}`} lang={locale} dir={locale==="ur"?"rtl":"ltr"}>
    <header className={styles.hero}>
      <div className={`th-controls ${styles.prefs}`}>
        <Appearance labels={m.theme}/>
        <label>{m.language}<select value={locale} onChange={e=>changeLocale(e.target.value)}>
          <option value="en" lang="en">English</option><option value="ur" lang="ur">اردو</option>
        </select></label>
      </div>
      <p className={styles.kicker}>{m.kicker}</p>
      <h1>{m.title}</h1>
      <p>{m.intro}</p>
      {locale==="ur" && <p>فہرست اردو میں ہے۔ انفرادی ٹولز فی الحال انگریزی میں ہیں۔</p>}
      <label className={styles.search}><Search aria-hidden size={21}/>
        <input type="search" dir="auto" value={query} maxLength={120} onChange={e=>changeQuery(e.target.value)} placeholder={m.placeholder} aria-label={m.search}/>
      </label>
    </header>
    <div className={styles.controls}>
      <div className={styles.filters} role="group" aria-label={m.filter}>{groups.map(g=><button key={g} type="button" aria-pressed={g===group} onClick={()=>setGroup(g)}>{m.labels[g]}</button>)}</div>
      <span role="status">{locale==="ur"?`${number} ٹولز`:`${number} ${matches.length===1?"tool":"tools"}`}</span>
    </div>
    <div className={styles.grid}>{matches.map(({category,label,summary,path,lang})=>{
      const Icon=icons[category];
      return <CardLink key={path} className={styles.card} href={cardHref(path)}>
        <span className={styles.tile}><Icon aria-hidden size={21}/></span>
        <ArrowUpRight className={styles.arrow} aria-hidden size={19}/>
        <span className={styles.category}>{m.labels[category]}</span>
        <h2 lang={lang} dir="auto">{label}</h2><p lang={lang} dir="auto">{summary}</p>
      </CardLink>;
    })}</div>
    {!matches.length && <div className={styles.empty}><p>{m.none}</p><button type="button" onClick={()=>{changeQuery("");setGroup("All")}}>{m.clear}</button></div>}
  </main>;
}
