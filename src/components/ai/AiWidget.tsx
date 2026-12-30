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
import { AnimatePresence, motion } from "framer-motion";
import { Sparkles, X } from "lucide-react";
import { flushSync } from "react-dom";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { LoadingState } from "@/components/ui/view-state";
import { Tip } from "@/components/ui/tooltip";
import { isModKey } from "@/lib/modKey";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import {
  useAiWidgetStore,
  WIDGET_MAX_WIDTH,
  WIDGET_MIN_WIDTH,
  type AiNews,
  type AiStatus,
} from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";

// The chat brings every module's tools with it, so not at startup.
const WidgetChat = lazy(() => import("./WidgetChat"));

const TASK_DRAWER_WIDTH = 480;
const FLOAT_MARGIN = 12;
/** What the closed widget takes: its button and a gap */
const BUTTON_SPACE = 64;
const NEWS_MS = 8000;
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
  const width = useAiWidgetStore((s) => (s.open ? s.width : BUTTON_SPACE));
  return useOnAiPage() ? 0 : width;
}

let focusBefore: HTMLElement | null = null;

function openWidget() {
  focusBefore = document.activeElement as HTMLElement | null;
  useAiWidgetStore.getState().setOpen(true);
}

function closeWidget() {
  // The button has to be back before it can get the focus.
  flushSync(() => useAiWidgetStore.getState().setOpen(false));
  const button = document.querySelector<HTMLElement>("[data-ai-button]");
  (focusBefore?.isConnected === false ? button : focusBefore)?.focus();
  focusBefore = null;
}

const composerIn = (root: ParentNode | null) =>
  root?.querySelector<HTMLTextAreaElement>("textarea[data-ai-composer]");

const STATUS: Record<AiStatus, string> = {
  idle: "",
  running: ", replying",
  waiting: ", waiting for your answer",
  unseen: ", new reply",
};

/** The closed widget, in the corner of every page. */
function WidgetButton() {
  const status = useAiWidgetStore((s) => s.status);
  const unread = useAiWidgetStore((s) => s.unread.length);
  const badge = status === "waiting" ? "!" : unread > 0 ? unread : null;
  return (
    <Tip label="Ask Badami AI" keys={isMacOS() ? "⌘J" : "Ctrl+J"} side="left">
    <motion.button
      type="button"
      data-ai-button
      onClick={openWidget}
      aria-label={`Badami AI${STATUS[status]}`}
      aria-expanded={false}
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.12 } }}
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      className="bg-lead elev-blue relative grid size-14 place-items-center rounded-full text-white outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {status === "running" && (
        <span className="absolute inset-0 animate-ping rounded-full bg-primary/30 [animation-duration:1.8s]" />
      )}
      <Sparkles className="relative size-6" aria-hidden />
      {badge !== null && (
        <motion.span
          key={badge}
          initial={{ scale: 0.3 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 480, damping: 18 }}
          className="absolute -top-1 -right-1 grid h-5 min-w-5 place-items-center rounded-full bg-almond px-1 text-[11px] font-bold text-night-deep"
          aria-hidden
        >
          {badge}
        </motion.span>
      )}
    </motion.button>
    </Tip>
  );
}

/** The first line of an answer that came in while the chat was closed. */
function NewsBubble({ news }: { news: AiNews }) {
  const { dismissNews } = useAiWidgetStore.getState();
  useEffect(() => {
    const timer = setTimeout(dismissNews, NEWS_MS);
    return () => clearTimeout(timer);
  }, [news, dismissNews]);

  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, scale: 0.9, x: 12 }}
      animate={{ opacity: 1, scale: 1, x: 0 }}
      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.17, ease: EASE_LEAVE } }}
      transition={{ duration: 0.42, ease: EASE_OUT }}
      className="glass absolute right-[70px] bottom-0 flex w-[340px] max-w-[calc(100vw-110px)] origin-bottom-right items-center gap-2.5 rounded-2xl p-2.5"
    >
      <span className="bg-lead grid size-9 shrink-0 place-items-center rounded-xl text-white">
        <Sparkles className="size-[18px]" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[13px] leading-[18px] font-semibold break-words">{news.text}</span>
        <span className="block text-xs text-ink-2">Badami AI answered</span>
      </span>
      <Button size="sm" variant="secondary" onClick={news.open} aria-label="Open answer">
        Open
      </Button>
      <button
        type="button"
        onClick={dismissNews}
        aria-label="Dismiss"
        className="grid size-7 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-track hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </motion.div>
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
  const news = useAiWidgetStore((s) => s.news);
  const closed = !open && !onAiPage;
  const ref = useRef<HTMLElement>(null);

  // Opened again while it was still closing, so the field didn't mount again.
  useEffect(() => {
    if (visible) composerIn(ref.current)?.focus();
  }, [visible]);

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
    <>
      {/* Beside a drawer that is open. Under drawers otherwise. */}
      <div
        style={{
          zIndex: "var(--ai-button-z, 30)",
          transform: "translateX(calc(-1 * var(--ai-float, 0px)))",
        }}
        className="absolute right-4 bottom-4 transition-transform duration-200 ease-out"
      >
        <AnimatePresence initial={false}>
          {closed && news && <NewsBubble key="news" news={news} />}
          {closed && <WidgetButton key="button" />}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {visible && (
          <motion.aside
            key="panel"
            ref={ref}
            aria-label="Badami AI"
            onKeyDown={handleKeyDown}
            initial={docked ? { opacity: 0, x: 24 } : { opacity: 0, y: 18, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
            // A docked chat takes room from the page, which should get it back at once.
            exit={
              docked
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, y: 8, scale: 0.97, transition: { duration: 0.17, ease: EASE_LEAVE } }
            }
            transition={{ duration: 0.42, ease: EASE_OUT, opacity: { duration: 0.14 } }}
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
              "z-[45] flex origin-bottom-right flex-col",
              docked
                ? "relative shrink-0 border-l border-border bg-card"
                : "glass absolute bottom-3 max-h-[calc(100%-24px)] max-w-[calc(100%-24px)] overflow-hidden rounded-3xl",
            )}
          >
            <ResizeHandles docked={docked} />
            <ErrorBoundary label="Badami AI" compact>
              <Suspense fallback={<LoadingState label="Opening the chat" className="h-full" />}>
                <WidgetChat docked={docked} onClose={closeWidget} />
              </Suspense>
            </ErrorBoundary>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}

/** Keep the floating chat and its button beside a task that is open, as far as the window allows. */
export function useWidgetBesideDrawer(isShown: boolean) {
  useLayoutEffect(() => {
    if (!isShown) return;
    const { style } = document.documentElement;
    style.setProperty("--ai-float", `${TASK_DRAWER_WIDTH + FLOAT_MARGIN}px`);
    // Above the shade of the drawer, to be of use there
    style.setProperty("--ai-button-z", "41");
    return () => {
      style.removeProperty("--ai-float");
      style.removeProperty("--ai-button-z");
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
