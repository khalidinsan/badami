import { isMacOS } from "@/lib/platform";
import type { Side } from "./panes";

export type TerminalAction =
  | "copy"
  | "paste"
  | "selectAll"
  | "find"
  | "findNext"
  | "findPrevious"
  | "splitRight"
  | "splitDown"
  | "closePane"
  | "bigger"
  | "smaller"
  | "normalSize"
  | Side;

const ARROWS: Record<string, Side> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

/**
 * What a key does in the terminal, apart from typing. On macOS the system
 * handles Cmd+C, V, and A. Elsewhere Ctrl+letter belongs to the shell, so
 * those need Shift too.
 */
export function terminalAction(e: KeyboardEvent): TerminalAction | null {
  const mac = isMacOS();
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null;
  if (e.altKey) return ARROWS[e.key] ?? null;
  const key = e.key.toLowerCase();
  if (key === "=" || key === "+") return "bigger";
  if (key === "-") return "smaller";
  if (key === "0") return "normalSize";
  if (mac) {
    if (key === "d") return e.shiftKey ? "splitDown" : "splitRight";
    if (key === "f" && !e.shiftKey) return "find";
    if (key === "g") return e.shiftKey ? "findPrevious" : "findNext";
    return null;
  }
  if (!e.shiftKey) return null;
  switch (key) {
    case "c":
      return "copy";
    case "v":
      return "paste";
    case "a":
      return "selectAll";
    case "f":
      return "find";
    case "d":
      return "splitRight";
    case "e":
      return "splitDown";
    default:
      return null;
  }
}

const KEYS: Partial<Record<TerminalAction, [mac: string, other: string]>> = {
  copy: ["⌘C", "Ctrl+Shift+C"],
  paste: ["⌘V", "Ctrl+Shift+V"],
  selectAll: ["⌘A", "Ctrl+Shift+A"],
  find: ["⌘F", "Ctrl+Shift+F"],
  splitRight: ["⌘D", "Ctrl+Shift+D"],
  splitDown: ["⇧⌘D", "Ctrl+Shift+E"],
  closePane: ["⌘W", ""],
};

/** The keys to show for it, or nothing */
export const actionKeys = (action: TerminalAction): string => KEYS[action]?.[isMacOS() ? 0 : 1] ?? "";

/** "Split right (⌘D)" */
export const withKeys = (label: string, action: TerminalAction): string => {
  const keys = actionKeys(action);
  return keys ? `${label} (${keys})` : label;
};
