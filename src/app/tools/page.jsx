import Directory from "./Directory";

export const metadata = {
  title: "Browse tools | ToolsHub",
  description: "Find PDF, image and everyday utilities in one searchable directory.",
  alternates: { canonical: "https://toolshub.kivyx.com/tools" },
};

export default async function ToolsPage({ searchParams }) {
  const query = await searchParams;
  return <Directory key={JSON.stringify(query)} initialLocale={query?.lang === "ur" ? "ur" : "en"} initialSearch={typeof query?.search === "string" ? query.search.slice(0, 120) : ""} />;
}
