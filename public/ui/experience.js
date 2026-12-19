(() => {
  const key = "toolshub.theme";
  const allowed = new Set(["system", "light", "dark"]);
  const media = matchMedia("(prefers-color-scheme: dark)");
  let mode = "system";
  function read() {
    try { const value = localStorage.getItem(key); return allowed.has(value) ? value : "system"; }
    catch { return "system"; }
  }
  function apply(next) {
    mode = allowed.has(next) ? next : "system";
    const resolved = mode === "system" ? (media.matches ? "dark" : "light") : mode;
    document.documentElement.dataset.toolshubTheme = resolved;
    document.dispatchEvent(new CustomEvent("toolshub:theme", { detail: { mode, resolved } }));
  }
  const api = Object.freeze({
    get mode() { return mode; },
    set(value) {
      if (!allowed.has(value)) return;
      try { localStorage.setItem(key, value); } catch {}
      apply(value);
    },
  });
  window.ToolsHubTheme = api;
  apply(read());
  window.addEventListener("storage", (event) => { if (event.key === key || event.key === null) apply(read()); });
  media.addEventListener("change", () => { if (mode === "system") apply(mode); });
})();
