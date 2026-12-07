import { useCallback, useEffect, useState } from "react";

const KEY = "tripwire.theme";
const saved = () => {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
};

/**
 * Dark by default (the brand); light is remembered per browser. `active` is
 * false on pages that are dark-only by design (the exit rehearsal), where the
 * saved choice is kept but not applied.
 */
export function useTheme(active = true, manage = true) {
  const [theme, setTheme] = useState(saved);
  useEffect(() => {
    if (!manage) return;
    const root = document.documentElement;
    const light = active && theme === "light";
    if (light) root.dataset.theme = "light";
    else delete root.dataset.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f5f4f1" : "#08090b");
  }, [theme, active, manage]);
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next = t === "light" ? "dark" : "light";
      try {
        localStorage.setItem(KEY, next);
      } catch {}
      return next;
    });
  }, []);
  return { theme, toggle };
}
