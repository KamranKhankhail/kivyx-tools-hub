"use client";

import { useEffect, useState } from "react";
import { Box, keyframes } from "@mui/material";
import { usePathname } from "next/navigation";

const sweep = keyframes`
  from { transform: translateX(-100%); }
  to { transform: translateX(340%); }
`;

const SHOW_DELAY_MS = 150;
const MAX_DURATION_MS = 6000;

export default function PageLoader() {
  const [loading, setLoading] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    let showTimer;
    let deadlineTimer;

    // A committed path change (including a redirect), browser history
    // activation, or a stalled navigation releases the same indicator.
    function clearTimers() {
      clearTimeout(showTimer);
      clearTimeout(deadlineTimer);
    }

    function stop() {
      clearTimers();
      setLoading(false);
    }

    stop();

    function handleClick(event) {
      if (
        event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
      ) return;

      const link = event.target instanceof Element
        ? event.target.closest("a[href]")
        : null;
      if (!link || link.hasAttribute("download")) return;

      const target = link.target || document.querySelector("base[target]")?.target;
      if (target && target.toLowerCase() !== "_self") return;

      const destination = new URL(link.href, window.location.href);
      const current = new URL(window.location.href);

      // usePathname tracks path commits, not query strings or fragments.
      // Same-document changes must not leave a loader awaiting a path change.
      if (
        destination.origin !== current.origin ||
        destination.pathname === current.pathname
      ) return;

      clearTimers();
      showTimer = setTimeout(() => setLoading(true), SHOW_DELAY_MS);
      deadlineTimer = setTimeout(stop, MAX_DURATION_MS);
    }

    // Capture observes both native and Next links before the router handles
    // the event. The visual indicator must never take control of the page.
    document.addEventListener("click", handleClick, true);
    window.addEventListener("popstate", stop);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", stop);
    return () => {
      clearTimers();
      document.removeEventListener("click", handleClick, true);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", stop);
    };
  }, [pathname]);

  if (!loading) return null;

  return (
    <Box
      data-page-loader
      aria-hidden="true"
      sx={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        zIndex: 9999,
        overflow: "hidden",
        pointerEvents: "none",
        backgroundColor: "#64748b",
        "&::before": {
          content: '""',
          display: "block",
          width: "30%",
          height: "100%",
          backgroundColor: "#5eead4",
          animation: `${sweep} 1s ease-in-out infinite`,
        },
        "@media (prefers-reduced-motion: reduce)": {
          "&::before": { animation: "none", width: "100%" },
        },
      }}
    />
  );
}
