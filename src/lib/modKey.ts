import { isMacOS } from "@/lib/platform";

/** Cmd on macOS, Ctrl elsewhere. On macOS, Ctrl+E and Ctrl+T edit text. */
export function isModKey(event: KeyboardEvent): boolean {
  return isMacOS() ? event.metaKey && !event.ctrlKey : event.ctrlKey;
}
