import { useSyncExternalStore } from "react";

const KEY = "app_theme";
const prefersDark = () => window.matchMedia("(prefers-color-scheme: dark)");

/** Kept, because listeners of a collected query list stop firing. */
let systemTheme: MediaQueryList;

function render() {
  const theme = localStorage.getItem(KEY) ?? "dark";
  const dark = theme === "dark" || (theme === "system" && prefersDark().matches);
  document.documentElement.classList.toggle("dark", dark);
}

/** Apply "light", "dark", or "system" in this window. Other open windows follow. */
export function applyTheme(theme: string) {
  localStorage.setItem(KEY, theme);
  render();
}

/** Apply the stored theme and keep following the system and other windows. */
export function initTheme() {
  render();
  systemTheme = prefersDark();
  systemTheme.addEventListener("change", render);
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) render();
  });
}

function subscribe(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/** The theme on screen, with "system" already resolved. */
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(subscribe, () =>
    document.documentElement.classList.contains("dark") ? "dark" : "light",
  );
}
