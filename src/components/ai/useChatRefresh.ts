import { useEffect } from "react";
import { useDataChanged } from "@/lib/dataEvents";
import { useAiChatStore } from "@/stores/aiChatStore";

/** Load the chats when they come into view, and again after a sync. */
export function useChatRefresh() {
  const refresh = useAiChatStore((s) => s.refresh);
  useEffect(() => refresh(), [refresh]);
  useDataChanged([], refresh); // no kind of its own, so this is only after a sync
}
