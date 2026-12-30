import { createContext, useContext, useEffect, useRef } from "react";
import { SquareX } from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import { useUnsavedWork } from "@/lib/quit";

interface TabActiveValue {
  /** The app tab this component is shown in */
  tabId: string | null;
  /** False while that tab is hidden. Hidden pages stay mounted. */
  isActive: boolean;
}

const TabActiveContext = createContext<TabActiveValue>({ tabId: null, isActive: true });
export const TabActiveProvider = TabActiveContext.Provider;

/**
 * Whether the page is the visible one. Window-level listeners, portaled
 * drawers, and polling have to check it, because hidden pages stay mounted.
 */
export function useTabActive(): TabActiveValue {
  return useContext(TabActiveContext);
}

/** Listen to `keydown` on the window, but only while this page is visible. */
export function useTabKeydown(handler: (event: KeyboardEvent) => void) {
  const { isActive } = useTabActive();
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!isActive) return;
    const listener = (event: KeyboardEvent) => latest.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [isActive]);
}

const unsavedInTab = new Map<object, { tabId: string; name: string }>();

/**
 * Ask before this page's app tab is closed, and before quitting. Pass what
 * would be lost while there is something to lose, otherwise null.
 */
export function useUnsavedInTab(name: string | null) {
  const { tabId } = useTabActive();
  useUnsavedWork(name);
  useEffect(() => {
    if (!name || !tabId) return;
    const key = {};
    unsavedInTab.set(key, { tabId, name });
    return () => {
      unsavedInTab.delete(key);
    };
  }, [name, tabId]);
}

/** Whether these app tabs may close. Asks when one of them has unsaved work. */
export async function confirmCloseTabs(tabIds: string[]): Promise<boolean> {
  const names = [...unsavedInTab.values()].filter((u) => tabIds.includes(u.tabId)).map((u) => u.name);
  if (names.length === 0) return true;
  return confirmAction({
    title: "Close before everything is finished?",
    description: `Not saved or still running: ${[...new Set(names)].join(", ")}. Closing loses it.`,
    icon: SquareX,
    tone: "amber",
    confirmLabel: "Close anyway",
    cancelLabel: "Keep open",
    destructive: true,
  });
}

type CloseHandler = () => boolean;
const closeHandlers = new Map<string, Set<{ current: CloseHandler }>>();

/**
 * Let Cmd+W close something inside the page, such as an open file, before it
 * closes the app tab. Return true when the handler took care of the key press,
 * which includes asking about unsaved changes.
 */
export function useCloseInnerTab(handler: CloseHandler) {
  const { tabId, isActive } = useTabActive();
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!tabId || !isActive) return;
    const handlers = closeHandlers.get(tabId) ?? new Set();
    closeHandlers.set(tabId, handlers);
    handlers.add(latest);
    return () => {
      handlers.delete(latest);
    };
  }, [tabId, isActive]);
}

/** Offer Cmd+W to the page first. True when the page handled it. */
export function closeInnerTab(tabId: string): boolean {
  return [...(closeHandlers.get(tabId) ?? [])].reverse().some((handler) => handler.current());
}
