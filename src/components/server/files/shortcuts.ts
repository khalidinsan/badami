import { isMacOS } from "@/lib/platform";

const MAC = isMacOS();

/** "⌘C" on macOS, "Ctrl+C" elsewhere */
export const withMod = (key: string) => (MAC ? `⌘${key}` : `Ctrl+${key}`);

/** What the keys are called in menus */
export const KEYS = {
  open: "Enter",
  rename: "F2",
  delete: MAC ? "⌘⌫" : "Del",
  up: MAC ? "⌘↑" : "Alt+↑",
  copy: withMod("C"),
  cut: withMod("X"),
  paste: withMod("V"),
  all: withMod("A"),
  find: withMod("F"),
  back: withMod("["),
  forward: withMod("]"),
  newFolder: MAC ? "⇧⌘N" : "Ctrl+Shift+N",
};
