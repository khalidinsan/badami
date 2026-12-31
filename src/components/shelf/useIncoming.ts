import { useEffect, useRef, useState, type RefObject } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useTabActive } from "@/components/layout/TabActive";
import { detectClientPlatform } from "@/lib/platform";
import { fromClipboard, fromPath, type NewFile } from "./addToShelf";
import { isBusy } from "./busy";

interface Incoming {
  /** `onNote` when they landed on the open note */
  onFiles: (files: NewFile[], source: "pasted" | "dropped", onNote: boolean) => void;
  onText: (text: string) => void;
}

/** What is dropped on the page, and what is pasted outside a field. True while files are held over it. */
export function useIncoming(page: RefObject<HTMLElement | null>, incoming: Incoming): boolean {
  const { isActive } = useTabActive();
  const [isOver, setIsOver] = useState(false);
  const latest = useRef(incoming);
  latest.current = incoming;

  useEffect(() => {
    if (!isActive) return;
    let stopped = false;
    let unlisten: (() => void) | undefined;
    // The event is for the whole window. Tauri calls the place physical, but only Windows reports physical pixels.
    const under = ({ x, y }: { x: number; y: number }) => {
      const scale = detectClientPlatform() === "windows" ? window.devicePixelRatio : 1;
      const element = document.elementFromPoint(x / scale, y / scale);
      return element && page.current?.contains(element) ? element : null;
    };
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") return setIsOver(false);
        const element = under(payload.position);
        if (payload.type !== "drop") return setIsOver(element !== null);
        setIsOver(false);
        if (element && payload.paths.length > 0) {
          latest.current.onFiles(payload.paths.map(fromPath), "dropped", !!element.closest("[data-note-editor]"));
        }
      })
      .then(
        (stop) => {
          if (stopped) stop();
          else unlisten = stop;
        },
        (err) => console.error("Couldn't listen for dropped files", err),
      );
    return () => {
      stopped = true;
      unlisten?.();
      setIsOver(false);
    };
  }, [isActive, page]);

  useEffect(() => {
    if (!isActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || !e.clipboardData || isBusy(e.target)) return;
      const files = [...e.clipboardData.files];
      const text = e.clipboardData.getData("text/plain");
      if (files.length === 0 && !text.trim()) return;
      e.preventDefault();
      if (files.length > 0) latest.current.onFiles(files.map(fromClipboard), "pasted", false);
      else latest.current.onText(text);
    };
    // WebKit only offers Paste outside a field to a page that says it takes it
    const onBeforePaste = (e: Event) => {
      if (!isBusy(e.target)) e.preventDefault();
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("beforepaste", onBeforePaste);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("beforepaste", onBeforePaste);
    };
  }, [isActive]);

  return isOver;
}
