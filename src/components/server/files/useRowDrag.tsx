import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Copy, FolderInput } from "lucide-react";
import { motion } from "framer-motion";
import { EASE_OUT } from "@/components/ui/motion";
import { isMacOS } from "@/lib/platform";
import { baseName, parentPath } from "@/lib/remoteFiles";
import { plural } from "./format";

const START_AFTER_PX = 6;
const EDGE_PX = 36;

interface Drag {
  paths: string[];
  x: number;
  y: number;
  /** Folder under the pointer that takes them */
  target: string | null;
  copy: boolean;
}

/**
 * Drag rows onto anything with `data-drop-folder`. It follows the pointer itself,
 * because Tauri takes the browser's own drag events for files from outside.
 */
export function useRowDrag(
  scroller: RefObject<HTMLElement | null>,
  onDrop: (paths: string[], folder: string, copy: boolean) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  /** A drag ends with a click, which must not select anything. */
  const justDragged = useRef(false);
  const stop = useRef(() => {});
  const latestDrop = useRef(onDrop);
  latestDrop.current = onDrop;
  useEffect(() => () => stop.current(), []);

  /** `begin` is called when it turns out to be a drag, and tells what is dragged. */
  const start = useCallback(
    (event: ReactPointerEvent, begin: () => string[]) => {
      const { clientX: startX, clientY: startY } = event;
      let current: Drag | null = null;
      let frame = 0;
      justDragged.current = false;

      const targetAt = (x: number, y: number, paths: string[]) => {
        const folder = document
          .elementFromPoint(x, y)
          ?.closest<HTMLElement>("[data-drop-folder]")?.dataset.dropFolder;
        if (!folder || paths.includes(folder)) return null;
        return paths.every((path) => parentPath(path) === folder) ? null : folder;
      };
      const show = (x: number, y: number, copy: boolean) => {
        if (!current) return;
        current = { ...current, x, y, copy, target: targetAt(x, y, current.paths) };
        setDrag(current);
      };
      const scroll = () => {
        const list = scroller.current;
        if (!current || !list) return;
        const { top, bottom, left, right } = list.getBoundingClientRect();
        const { x, y } = current;
        if (x >= left && x <= right) {
          const by = y < top + EDGE_PX ? y - top - EDGE_PX : y > bottom - EDGE_PX ? y - bottom + EDGE_PX : 0;
          if (by !== 0 && y > top - EDGE_PX && y < bottom + EDGE_PX) {
            list.scrollTop += by / 3;
            show(x, y, current.copy);
          }
        }
        frame = requestAnimationFrame(scroll);
      };

      const onMove = (e: PointerEvent) => {
        if (!current) {
          if (Math.hypot(e.clientX - startX, e.clientY - startY) < START_AFTER_PX) return;
          current = { paths: begin(), x: 0, y: 0, target: null, copy: false };
          document.body.style.webkitUserSelect = "none";
          frame = requestAnimationFrame(scroll);
        }
        show(e.clientX, e.clientY, isMacOS() ? e.altKey : e.ctrlKey);
      };
      const end = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", end);
        document.removeEventListener("keydown", onKey, true);
        cancelAnimationFrame(frame);
        document.body.style.webkitUserSelect = "";
        if (current) {
          justDragged.current = true;
          setDrag(null);
        }
        current = null;
      };
      const onUp = () => {
        const done = current;
        end();
        if (done?.target) latestDrop.current(done.paths, done.target, done.copy);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !current) return;
        e.preventDefault();
        e.stopPropagation();
        end();
      };

      stop.current();
      stop.current = end;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", end);
      document.addEventListener("keydown", onKey, true);
    },
    [scroller],
  );

  const Icon = drag?.copy ? Copy : FolderInput;
  const what = drag && (drag.paths.length === 1 ? baseName(drag.paths[0]) : plural(drag.paths.length, "item"));
  const ghost =
    drag &&
    createPortal(
      <motion.div
        role="status"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.14, ease: EASE_OUT }}
        className="bg-lead elev-blue pointer-events-none fixed z-[60] flex max-w-80 items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-semibold text-white"
        style={{ left: drag.x + 12, top: drag.y - 8 }}
      >
        <Icon className="size-3.5 shrink-0" />
        <span className="truncate">
          {drag.target ? `${drag.copy ? "Copy" : "Move"} ${what} to ${baseName(drag.target)}` : what}
        </span>
      </motion.div>,
      document.body,
    );

  return { start, ghost, target: drag?.target ?? null, justDragged };
}
