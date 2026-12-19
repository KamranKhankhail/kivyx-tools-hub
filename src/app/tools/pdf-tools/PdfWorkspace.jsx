"use client";
import { useEffect, useRef } from "react";

export default function PdfWorkspace({ initialTool, search }) {
  const frame = useRef(null);
  useEffect(() => {
    function updateAddress(event) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      const tool = event.data?.pdfTool;
      if (typeof tool !== "string" || !/^[a-z0-9-]{0,70}$/.test(tool)) return;
      const url = new URL(window.location.href);
      if (tool) url.searchParams.set("tool", tool);
      else url.searchParams.delete("tool");
      if (url.href !== window.location.href) {
        window.history.replaceState(window.history.state, "", url.href);
      }
    }
    window.addEventListener("message", updateAddress);
    return () => window.removeEventListener("message", updateAddress);
  }, []);

  const query = new URLSearchParams({ tool: initialTool, search });
  return (
    <iframe ref={frame} title="ToolsHub PDF Tools"
      src={"/pdf-studio/index.html?" + query.toString()}
      style={{ display: "block", width: "100%", height: "100dvh", minHeight: "min(100vh, 24rem)", border: 0 }}
      referrerPolicy="same-origin"
    />
  );
}
