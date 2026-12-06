import React from "react";
import { THEMES } from "./themes.js";
export { THEMES };

// ─── Theme system ─────────────────────────────────────────────────────────────
// The colour tables live in themes.js.
export const _savedTheme = localStorage.getItem("kc_theme") || "dark";
export const ThemeCtx = React.createContext(THEMES[_savedTheme] || THEMES.dark);
export function useTheme() { return React.useContext(ThemeCtx); }
