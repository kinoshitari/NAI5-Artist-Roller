import { useLayoutEffect, useState } from "react";
import { Palette } from "lucide-react";

export const themeKey = "nai5-interface-theme-v1";
export const themeOptions = {
  rimworld: "RimWorld",
  light: "OpenAI 浅色",
  dark: "OpenAI 深色",
} as const;
export type Theme = keyof typeof themeOptions;
export function readTheme(value: string | null): Theme {
  return value === "light" || value === "dark" ? value : "rimworld";
}
export function useTheme() {
  const [theme, change] = useState<Theme>(() => {
    try { return readTheme(localStorage.getItem(themeKey)); } catch { return "rimworld"; }
  });
  useLayoutEffect(() => {
    if (theme === "rimworld") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(themeKey, theme); } catch { /* applies to this page */ }
  }, [theme]);
  return [theme, change] as const;
}
export function ThemePicker({ theme, change }: { theme: Theme; change: (theme: Theme) => void }) {
  return <label className="theme-picker" title="切换外观">
    <Palette size={15} aria-hidden/>
    <select aria-label="界面主题" value={theme} onChange={e => change(readTheme(e.target.value))}>
      {Object.entries(themeOptions).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>
  </label>;
}
