const origin = "https://toolshub.kivyx.com";

export default function sitemap() {
  return [
    "/", "/tools", "/tools/pdf-tools", "/tools/merge-pdfs", "/tools/split-pdfs",
    "/tools/rotate-pdf-pages", "/tools/delete-pdf-pages", "/tools/image-compressor",
    "/tools/image-format-converter", "/tools/nature-color-palette", "/tools/qr-code-generator",
    "/tools/password-generator", "/tools/universal-unit-converter", "/privacy-policy",
  ].map((path) => ({
    url: origin + path,
    changeFrequency: path === "/" ? "daily" : "weekly",
    priority: path === "/" ? 1 : path === "/tools" || path === "/tools/pdf-tools" ? 0.9 : 0.7,
  }));
}
