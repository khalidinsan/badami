import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Bot } from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { LoadingState } from "@/components/ui/view-state";
import { isModKey } from "@/lib/modKey";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import {
  useAiWidgetStore,
  WIDGET_MAX_WIDTH,
  WIDGET_MIN_WIDTH,
  type AiStatus,
} from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";

// The chat brings every module's tools with it, so not at startup.
const WidgetChat = lazy(() => import("./WidgetChat"));

const TASK_DRAWER_WIDTH = 480;
const FLOAT_MARGIN = 12;
const wideWindow = window.matchMedia("(min-width: 1100px)");

/** Beside the page only where that leaves enough room for the page. */
export function useCanDock() {
  return useSyncExternalStore(
    (onChange) => {
      wideWindow.addEventListener("change", onChange);
      return () => wideWindow.removeEventListener("change", onChange);
    },
    () => wideWindow.matches,
  );
}

/** The AI Chat page already shows the same chats. */
const useOnAiPage = () =>
  useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.type === "ai");

/** Width that the widget takes from the right of the window, or 0 */
export function useWidgetWidth() {
  const width = useAiWidgetStore((s) => (s.open ? s.width : 0));
  return useOnAiPage() ? 0 : width;
}

let focusBefore: HTMLElement | null = null;

function openWidget() {
  focusBefore = document.activeElement as HTMLElement | null;
  useAiWidgetStore.getState().setOpen(true);
}

function closeWidget() {
  useAiWidgetStore.getState().setOpen(false);
  focusBefore?.focus();
}

const composerIn = (root: ParentNode | null) =>
  root?.querySelector<HTMLTextAreaElement>("textarea[data-ai-composer]");

const STATUS: Record<AiStatus, { label: string; dot?: string }> = {
  idle: { label: "" },
  running: { label: ", replying", dot: "animate-pulse bg-primary" },
  waiting: { label: ", waiting for your answer", dot: "bg-amber-500" },
  unseen: { label: ", new reply", dot: "bg-primary" },
};

/** In the tab bar, so it is on every page and covers nothing. */
export function AiWidgetButton() {
  const open = useAiWidgetStore((s) => s.open);
  const status = useAiWidgetStore((s) => s.status);
  if (useOnAiPage()) return null;
  const { label, dot } = STATUS[status];
  return (
    <button
      onClick={open ? closeWidget : openWidget}
      aria-label={`Badami AI${label}`}
      aria-expanded={open}
      title={`Badami AI (${isMacOS() ? "⌘J" : "Ctrl+J"})`}
      className={cn(
        "relative mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors",
        open
          ? "bg-primary/15 text-primary"
          : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
      )}
    >
      <Bot className="h-3.5 w-3.5" />
      {dot && <span className={cn("absolute right-0 top-0 h-2 w-2 rounded-full", dot)} />}
    </button>
  );
}

export function AiWidget() {
  const open = useAiWidgetStore((s) => s.open);
  const canDock = useCanDock();
  const docked = useAiWidgetStore((s) => s.docked) && canDock;
  const width = useAiWidgetStore((s) => s.width);
  const height = useAiWidgetStore((s) => s.height);
  const onAiPage = useOnAiPage();
  const visible = open && !onAiPage;
  const ref = useRef<HTMLElement>(null);

  // Drawers end where the docked chat starts.
  useLayoutEffect(() => {
    if (!visible || !docked) return;
    const { style } = document.documentElement;
    style.setProperty("--ai-dock", `${width}px`);
    return () => {
      style.removeProperty("--ai-dock");
    };
  }, [visible, docked, width]);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!isModKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "j") return;
      e.preventDefault();
      if (onAiPage) return;
      if (!visible) openWidget();
      else if (ref.current?.contains(document.activeElement)) closeWidget();
      else composerIn(ref.current)?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [visible, onAiPage]);

  if (!visible) return null;

  const handleKeyDown = (e: KeyboardEvent) => {
    // Menus are outside this element, but their events arrive here too.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const closes =
      (isModKey(e.nativeEvent) && !e.shiftKey && e.key.toLowerCase() === "w") ||
      (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing);
    if (closes) {
      e.preventDefault();
      e.stopPropagation();
      closeWidget();
    } else if (!e.metaKey && !e.ctrlKey) {
      // Pages have shortcuts on single keys, such as Delete for the selected task.
      e.stopPropagation();
    }
  };

  return (
    <aside
      ref={ref}
      aria-label="Badami AI"
      onKeyDown={handleKeyDown}
      style={
        docked
          ? { width }
          : {
              width,
              height,
              right: `clamp(${FLOAT_MARGIN}px, var(--ai-float, 0px), max(${FLOAT_MARGIN}px, 100vw - ${width + FLOAT_MARGIN}px))`,
            }
      }
      className={cn(
        // Above drawers, below dialogs
        "z-[45] flex flex-col bg-background",
        docked
          ? "relative shrink-0 border-l border-border/60"
          : "absolute bottom-3 max-h-[calc(100%-24px)] max-w-[calc(100%-24px)] animate-in overflow-hidden rounded-xl border border-border shadow-2xl fade-in-0 slide-in-from-bottom-2",
      )}
    >
      <ResizeHandles docked={docked} />
      <ErrorBoundary label="Badami AI" compact>
        <Suspense fallback={<LoadingState label="Loading chat..." className="h-full" />}>
          <WidgetChat docked={docked} onClose={closeWidget} />
        </Suspense>
      </ErrorBoundary>
    </aside>
  );
}

/** Keep the floating chat beside a task that is open, as far as the window allows. */
export function useWidgetBesideDrawer(isShown: boolean) {
  useLayoutEffect(() => {
    if (!isShown) return;
    const { style } = document.documentElement;
    style.setProperty("--ai-float", `${TASK_DRAWER_WIDTH + FLOAT_MARGIN}px`);
    return () => {
      style.removeProperty("--ai-float");
    };
  }, [isShown]);
}

function ResizeHandles({ docked }: { docked: boolean }) {
  const width = useAiWidgetStore((s) => s.width);
  const { resize, saveLayout } = useAiWidgetStore.getState();
  const start = useRef<{ x: number; y: number; width: number; height: number } | null>(null);

  const handlers = (wide: boolean, tall: boolean) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      // The real size: a small window can make it smaller than the saved one.
      const box = e.currentTarget.parentElement!.getBoundingClientRect();
      start.current = { x: e.clientX, y: e.clientY, width: box.width, height: box.height };
    },
    onPointerMove: (e: PointerEvent) => {
      const from = start.current;
      if (!from) return;
      resize({
        ...(wide && { width: from.width + from.x - e.clientX }),
        ...(tall && { height: from.height + from.y - e.clientY }),
      });
    },
    onLostPointerCapture: () => {
      start.current = null;
      saveLayout();
    },
  });

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chat"
        aria-valuenow={width}
        aria-valuemin={WIDGET_MIN_WIDTH}
        aria-valuemax={WIDGET_MAX_WIDTH}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          resize({ width: width + (e.key === "ArrowLeft" ? 20 : -20) });
          saveLayout();
        }}
        className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-ew-resize outline-none transition-colors hover:bg-primary/30 focus-visible:bg-primary/50"
        {...handlers(true, false)}
      />
      {!docked && (
        <>
          <div
            className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-ns-resize transition-colors hover:bg-primary/30"
            {...handlers(false, true)}
          />
          <div className="absolute left-0 top-0 z-20 h-3 w-3 cursor-nwse-resize" {...handlers(true, true)} />
        </>
      )}
    </>
  );
}
