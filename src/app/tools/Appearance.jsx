"use client";
import { useEffect, useState } from "react";

export function Appearance({ labels }) {
  const [mode, setMode] = useState("system");
  useEffect(() => {
    const update = () => setMode(window.ToolsHubTheme?.mode || "system");
    update();
    document.addEventListener("toolshub:theme", update);
    return () => document.removeEventListener("toolshub:theme", update);
  }, []);
  return <label>{labels.label}
    <select value={mode} onChange={event=>window.ToolsHubTheme?.set(event.target.value)}>
      <option value="system">{labels.system}</option>
      <option value="light">{labels.light}</option>
      <option value="dark">{labels.dark}</option>
    </select>
  </label>;
}
