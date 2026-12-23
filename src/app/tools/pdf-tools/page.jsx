import PdfWorkspace from "./PdfWorkspace";

export const metadata = {
  title: "PDF Tools | Edit, organize, convert and sign PDFs | ToolsHub",
  description: "Work with PDFs in your browser. Edit existing text, combine pages, fill forms, convert files and preview your results.",
  alternates: { canonical: "https://toolshub.kivyx.com/tools/pdf-tools" },
};

export default async function PdfToolsPage({ searchParams }) {
  const params = await searchParams;
  const tool = typeof params?.tool === "string" && /^[a-z0-9-]{1,70}$/.test(params.tool) ? params.tool : "";
  const search = typeof params?.search === "string" ? params.search.slice(0, 120) : "";
  const directoryLocale = params?.directoryLang === "ur" ? "ur" : "en";
  const directorySearch = typeof params?.directorySearch === "string" ? params.directorySearch.slice(0, 120).trim() : "";
  const returnParams = new URLSearchParams();
  if (directoryLocale === "ur") returnParams.set("lang", "ur");
  if (directorySearch) returnParams.set("search", directorySearch);
  const returnHref = "/tools" + (returnParams.size ? "?" + returnParams.toString() : "");
  return (
    <main style={{ width: "100%", minWidth: 0 }}>
      <PdfWorkspace initialTool={tool} search={search} directoryLocale={directoryLocale} returnHref={returnHref} />
    </main>
  );
}

