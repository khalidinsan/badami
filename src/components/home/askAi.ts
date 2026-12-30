import { toastError } from "@/lib/errors";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";

/** Open the AI chat over the page and ask this in a new chat. False when it couldn't open. */
export async function askAi(question: string): Promise<boolean> {
  try {
    // Imported here because the chat brings every module's tools with it, so
    // it must not be loaded at startup.
    const { useAiChatStore } = await import("@/stores/aiChatStore");
    // First, because opening can switch to a chat with a new reply
    useAiWidgetStore.getState().setOpen(true);
    const { newId, chats, newChat, setDraft, send } = useAiChatStore.getState();
    newChat();
    const started = chats[newId].draft.trim();
    setDraft(newId, started ? `${started}\n${question}` : question);
    // What the user was already writing is theirs to send. Without a model it
    // stays a draft too, and the chat says how to set one up.
    if (!started) void send(newId);
    return true;
  } catch (err) {
    toastError("Couldn't open the AI chat", err);
    return false;
  }
}
