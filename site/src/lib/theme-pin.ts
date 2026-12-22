export const THEME_PIN_SCRIPT = `(() => {
  let mode = "auto";
  try {
    const stored = localStorage.getItem("xc-theme");
    if (stored === "light" || stored === "dark") mode = stored;
  } catch {}
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const apply = () => {
    const resolved = mode === "auto" ? (media.matches ? "dark" : "light") : mode;
    const switching = root.dataset.theme !== undefined && root.dataset.theme !== resolved;
    if (switching) root.dataset.themeSwitching = "";
    root.dataset.theme = resolved;
    root.dataset.themeMode = mode;
    if (switching) {
      void getComputedStyle(root).colorScheme;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => delete root.dataset.themeSwitching);
      });
    }
  };
  apply();
  media.addEventListener("change", () => {
    if (mode === "auto") apply();
  });
  window.__xcTheme = {
    get mode() {
      return mode;
    },
    set(next) {
      mode = next;
      try {
        if (next === "auto") localStorage.removeItem("xc-theme");
        else localStorage.setItem("xc-theme", next);
      } catch {}
      apply();
      window.dispatchEvent(new CustomEvent("xc-theme-change"));
    },
  };
})();`;
