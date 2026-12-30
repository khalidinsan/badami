import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMacOS } from "@/lib/platform";

/**
 * Whether the window's own buttons lie over the page: on macOS, except while the
 * window fills the screen and has none.
 */
export function useWindowButtons(): boolean {
  const [shown, setShown] = useState(isMacOS);
  useEffect(() => {
    if (!isMacOS()) return;
    let open = true;
    const win = getCurrentWindow();
    const check = () =>
      win.isFullscreen().then(
        (fullscreen) => open && setShown(!fullscreen),
        () => {},
      );
    void check();
    const listening = win.onResized(check);
    return () => {
      open = false;
      listening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  return shown;
}
