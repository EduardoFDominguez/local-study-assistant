import { useEffect, useState } from "react";

export type Theme = "light" | "dark";
const KEY = "lsa-theme";

export function readTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark"; // dark by default, like the screenshot
  } catch {
    return "dark";
  }
}

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
}

/** Current theme plus a toggle. Both app windows share localStorage, so a change in one updates the other. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setTheme(readTheme());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* the theme still changes for this session */
    }
    setTheme(next);
  }

  return [theme, toggle];
}

export const THEME_ICON = {
  light: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z", // moon: switch to dark
  dark: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", // sun
};
