import { useEffect, useRef } from "react";
import { create } from "zustand";
import { useTabActive } from "@/components/layout/TabActive";
import type { SmartListType } from "@/types/task";

export type IntentPage =
  | "projects"
  | "tasks"
  | "servers"
  | "credentials"
  | "api"
  | "database"
  | "local-dev"
  | "shelf";

/** What a page is asked to do once it is on screen. */
export type OpenIntent = { type: "open"; id: string } | { type: "create" };
/** Tasks can also be asked to show one of its lists, and Credentials to import passwords. */
type IntentOf<P extends IntentPage> =
  | OpenIntent
  | (P extends "tasks" ? { type: "list"; list: SmartListType } : never)
  | (P extends "credentials" ? { type: "import" } : never);

const useIntentStore = create<{
  pending: { page: IntentPage; intent: IntentOf<IntentPage> } | null;
}>(() => ({
  pending: null,
}));

export function requestIntent<P extends IntentPage>(page: P, intent: IntentOf<P>) {
  useIntentStore.setState({ pending: { page, intent } });
}

/**
 * Handle a request to open an item or start a new one. Runs once per request,
 * in the visible tab of the page. The page may have just mounted, so don't
 * expect its data to be loaded yet.
 */
export function useOpenIntent<P extends IntentPage>(
  page: P,
  handler: (intent: IntentOf<P>) => void,
) {
  const { isActive } = useTabActive();
  const pending = useIntentStore((s) => s.pending);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    // Read again: another tab of the same page may have taken it already.
    const current = useIntentStore.getState().pending;
    if (!isActive || current?.page !== page) return;
    useIntentStore.setState({ pending: null });
    latest.current(current.intent as IntentOf<P>);
  }, [isActive, page, pending]);
}
