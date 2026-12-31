import { createContext, useContext } from "react";

/** Hears which height the window needs for an open menu, and null when it is closed. For a window that can grow. */
export const MenuRoomContext = createContext<(height: number | null) => void>(() => {});

/** Enough for the longest menu of the bar over a selection */
const LONG_MENU = 440;

/** `onOpenChange` for a menu that stays inside the window by itself */
export function useMenuRoom() {
  const ask = useContext(MenuRoomContext);
  return (open: boolean) => ask(open ? LONG_MENU : null);
}
