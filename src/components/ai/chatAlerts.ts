import { toast } from "sonner";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useAiWidgetStore, type AiStatus } from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";

/** Chats whose toast is shown, with the approval it is about */
const shown = new Map<string, string>();
/** The chat whose reply ended while it wasn't on screen */
let unseen: string | null = null;

const isOnAiPage = () => {
  const { tabs, activeTabId } = useAppTabStore.getState();
  return tabs.some((tab) => tab.id === activeTabId && tab.type === "ai");
};

/** Whether some chat is on screen, on its page or in the widget */
const isChatVisible = () => isOnAiPage() || useAiWidgetStore.getState().open;

function showChat(id: string) {
  useAiChatStore.getState().selectChat(id);
  if (!isOnAiPage()) useAiWidgetStore.getState().setOpen(true);
}

function update() {
  const { chats, activeId, conversations } = useAiChatStore.getState();
  const isSeen = (id: string) => id === activeId && isChatVisible();

  for (const id of shown.keys()) {
    if (!chats[id]?.run?.approval || isSeen(id)) {
      shown.delete(id);
      toast.dismiss(`ai-approval-${id}`);
    }
  }
  for (const [id, { run }] of Object.entries(chats)) {
    const pending = run?.approval;
    if (!pending || isSeen(id) || shown.get(id) === pending.callId) continue;
    shown.set(id, pending.callId);
    const chat = conversations?.find((c) => c.id === id)?.title;
    toast.warning("Badami AI is waiting for your answer", {
      id: `ai-approval-${id}`,
      description: chat ? `${pending.approval.title} (chat "${chat}")` : pending.approval.title,
      duration: Infinity,
      action: { label: "Show", onClick: () => showChat(id) },
    });
  }

  if (unseen && (!chats[unseen] || isSeen(unseen))) unseen = null;
  const runs = Object.values(chats).flatMap(({ run }) => run ?? []);
  const status: AiStatus = runs.some((run) => run.approval)
    ? "waiting"
    : runs.length > 0
      ? "running"
      : unseen
        ? "unseen"
        : "idle";
  if (useAiWidgetStore.getState().status !== status) useAiWidgetStore.setState({ status });
}

// For as long as the app runs: a reply goes on after its page is closed.
useAiChatStore.subscribe((state, before) => {
  if (state.chats === before.chats && state.activeId === before.activeId) return;
  for (const [id, chat] of Object.entries(state.chats)) {
    if (before.chats[id]?.run && !chat.run) unseen = id;
  }
  update();
});
useAppTabStore.subscribe(update);
useAiWidgetStore.subscribe((state, before) => {
  if (state.open === before.open) return;
  // Opened to see the new reply, so not another chat
  if (state.open && unseen) useAiChatStore.getState().selectChat(unseen);
  update();
});
