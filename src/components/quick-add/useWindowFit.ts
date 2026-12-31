import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { quickAddWindow } from "@/lib/quickAdd/window";

const WIDTH = 620;
const LOWEST = 150;
/** As high as Quick Search. After that the note scrolls. */
const HIGHEST = 534;
const EXPANDED = { width: 820, height: 640 };
/** So a menu is gone before the window gets smaller */
const LEAVE_MS = 170;
/** A window that can't grow, such as on a low screen, still opens the menu */
const GROW_LIMIT_MS = 150;

/** The text takes the room that is left. How much more it needs, or less than zero when it has too much. */
function missingHeight(text: HTMLElement): number {
  const { paddingTop, paddingBottom } = getComputedStyle(text);
  const lines = [...text.children].reduce((sum, child) => sum + (child as HTMLElement).offsetHeight, 0);
  return lines + parseFloat(paddingTop) + parseFloat(paddingBottom) - text.clientHeight;
}

/**
 * Makes the window as high as what is in it: the children of `body`, of which the text of the note
 * can scroll, and `foot`. A picker or menu asks for more with `room`, and opens once it is there.
 */
export function useWindowFit(expanded: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const rooms = useRef(new Map<string, number>());
  const leaving = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const asked = useRef("");
  const isExpanded = useRef(expanded);

  /** Returns the height the window gets */
  const fit = useCallback((again = false) => {
    let { width, height } = EXPANDED;
    if (!isExpanded.current) {
      const content = [...body.current!.children].reduce(
        (sum, child) => sum + (child as HTMLElement).offsetHeight,
        foot.current!.offsetHeight,
      );
      const text = body.current!.querySelector<HTMLElement>("[data-note-scroll]");
      width = WIDTH;
      height = Math.min(Math.max(LOWEST, content + (text ? missingHeight(text) : 0), ...rooms.current.values()), HIGHEST);
    }
    const size = `${width}x${height}`;
    if (again || size !== asked.current) {
      asked.current = size;
      quickAddWindow.resize(width, height).catch((err) => console.error("Couldn't resize Quick add:", err));
    }
    return height;
  }, []);

  useLayoutEffect(() => {
    isExpanded.current = expanded;
    fit();
  }, [expanded, fit]);

  useEffect(() => {
    const seen = new WeakSet<Element>();
    const watch = () => {
      const text = body.current!.querySelector("[data-note-scroll]");
      for (const element of [foot.current!, body.current!, ...body.current!.children, ...(text ? [text, ...text.children] : [])]) {
        if (seen.has(element)) continue;
        seen.add(element);
        sizes.observe(element);
      }
      fit();
    };
    const sizes = new ResizeObserver(watch);
    // The strips, the files, and the note come and go, and the editor is loaded later
    const parts = new MutationObserver(watch);
    parts.observe(body.current!, { childList: true, subtree: true });
    watch();
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [fit]);

  const room = useCallback(
    async (who: string, height: number | null) => {
      // It was opened again
      clearTimeout(leaving.current.get(who));
      if (height === null) {
        const leave = () => {
          rooms.current.delete(who);
          fit();
        };
        leaving.current.set(who, setTimeout(leave, LEAVE_MS));
        return;
      }
      rooms.current.set(who, Math.ceil(height));
      const wanted = fit();
      if (window.innerHeight >= wanted) return;
      await new Promise<void>((resolve) => {
        const done = () => {
          window.removeEventListener("resize", check);
          clearTimeout(limit);
          resolve();
        };
        const check = () => window.innerHeight >= wanted && done();
        const limit = setTimeout(done, GROW_LIMIT_MS);
        window.addEventListener("resize", check);
      });
    },
    [fit],
  );

  return { body, foot, fit, room };
}
