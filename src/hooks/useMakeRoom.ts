import { useLayoutEffect, useRef } from "react";

/**
 * Give the ref to what stands beside a panel. When the panel comes or goes, this glides to its
 * new place, while its width changes only once.
 */
export function useMakeRoom<T extends HTMLElement>(open: boolean, width: number) {
  const ref = useRef<T>(null);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    ref.current?.animate([{ transform: `translateX(${open ? -width : width}px)` }, { transform: "none" }], {
      duration: 260,
      easing: "cubic-bezier(0.16, 1, 0.3, 1)",
    });
  }, [open, width]);
  return ref;
}
