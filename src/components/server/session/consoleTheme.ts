import type { ITheme } from "@xterm/xterm";
import { getTerminalTheme } from "@/lib/terminalThemes";

/** Badami's own look, for the "dark" setting. Transparent, over `bg-console`. */
const CONSOLE: ITheme = {
  background: "#00000000",
  foreground: "#dce6ff",
  cursor: "#a9cbff",
  cursorAccent: "#0a1229",
  selectionBackground: "#3a5bb880",
  black: "#1c294f",
  red: "#ffa3a6",
  green: "#7de6be",
  yellow: "#ffc98f",
  blue: "#8fb4ff",
  magenta: "#c9b3ff",
  cyan: "#a9cbff",
  white: "#dce6ff",
  brightBlack: "#8fa3d1",
  brightRed: "#ffbcbe",
  brightGreen: "#a5f0d3",
  brightYellow: "#ffdcb5",
  brightBlue: "#b3ccff",
  brightMagenta: "#dccdff",
  brightCyan: "#c8deff",
  brightWhite: "#ffffff",
};

export const consoleTheme = (setting: string): ITheme =>
  setting === "dark" ? CONSOLE : getTerminalTheme(setting);
