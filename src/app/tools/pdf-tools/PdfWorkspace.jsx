"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export default function PdfWorkspace({ initialTool, search }) {
  const frame = useRef(null);
  const [startup, setStartup] = useState("loading");

  // A frame load event alone can also mean a failed document or script.
  const checkReady = useCallback(() => {
    let ready = false;
    try {
      ready = frame.current?.contentDocument?.documentElement?.dataset.pdfWorkspaceReady === "true";
    } catch {
      // An inaccessible error document cannot have initialized the workspace.
    }
    setStartup(current => ready ? "ready" : current === "ready" ? "loading" : current);
  }, []);

  useEffect(() => {
    function updateAddress(event) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.pdfWorkspaceReady === true) checkReady();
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
    checkReady(); // Also handle a fast frame that initialized before hydration.
    return () => window.removeEventListener("message", updateAddress);
  }, [checkReady]);

  useEffect(() => {
    if (startup !== "loading") return;
    const timeout = setTimeout(() => setStartup(current => current === "loading" ? "slow" : current), 10000);
    return () => clearTimeout(timeout);
  }, [startup]);

  const query = new URLSearchParams({ tool: initialTool, search });
  return (
    <>
      {startup !== "ready" && (
        <section className="th-experience th-pdf-startup" aria-label="PDF workspace status">
          <p role="status">{startup === "slow"
            ? "The PDF workspace hasn’t finished starting. You can wait a little longer or return to all tools."
            : "Opening the PDF workspace…"}</p>
          <a href="/tools">Return to all tools</a>
        </section>
      )}
      <iframe ref={frame} title="ToolsHub PDF Tools" onLoad={checkReady}
        src={"/pdf-studio/index.html?" + query.toString()}
        style={{ display: "block", width: "100%", height: "100dvh", minHeight: "min(100vh, 24rem)", border: 0 }}
        referrerPolicy="same-origin"
      />
    </>
  );
}
