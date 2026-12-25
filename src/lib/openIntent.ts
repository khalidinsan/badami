import { useEffect, useRef } from "react";
import { create } from "zustand";
import { useTabActive } from "@/components/layout/TabActive";

export type IntentPage = "projects" | "tasks" | "servers" | "credentials" | "api" | "database";

/** What Quick Search asks a page to do once it is on screen. */
export type OpenIntent = { type: "open"; id: string } | { type: "create" };

const useIntentStore = create<{ pending: { page: IntentPage; intent: OpenIntent } | null }>(() => ({
  pending: null,
}));

export function requestIntent(page: IntentPage, intent: OpenIntent) {
  useIntentStore.setState({ pending: { page, intent } });
}

/**
 * Handle a request to open an item or start a new one. Runs once per request,
 * in the visible tab of the page. The page may have just mounted, so don't
 * expect its data to be loaded yet.
 */
export function useOpenIntent(page: IntentPage, handler: (intent: OpenIntent) => void) {
  const { isActive } = useTabActive();
  const pending = useIntentStore((s) => s.pending);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    // Read again: another tab of the same page may have taken it already.
    const current = useIntentStore.getState().pending;
    if (!isActive || current?.page !== page) return;
    useIntentStore.setState({ pending: null });
    latest.current(current.intent);
  }, [isActive, page, pending]);
}
