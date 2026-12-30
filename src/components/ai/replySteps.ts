import type { ChatMessage } from "@/lib/aiChat";
import { useAiChatStore } from "@/stores/aiChatStore";

/** How many tools the current answer has used, and the latest one. */
export function currentStep(messages: ChatMessage[]) {
  let count = 0;
  let label: string | undefined;
  for (let i = messages.length - 1; i >= 0 && messages[i].role !== "user"; i--) {
    const activities = messages[i].activities;
    if (!activities?.length) continue;
    label ??= activities[activities.length - 1].label;
    count += activities.length;
  }
  return { count, label };
}

/** What the assistant does in this chat now, or null when it does nothing. */
export function useRunLine(id: string): string | null {
  return useAiChatStore((s) => {
    const { run, messages } = s.chats[id];
    if (!run) return null;
    if (run.stopping) return "Stopping";
    if (run.approval) return "Waiting for you";
    const { count } = currentStep(messages);
    return count > 0 ? `Working, step ${count}` : "Thinking";
  });
}
