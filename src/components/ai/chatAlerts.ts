import { useActivityStore } from "@/stores/activityStore";
import { useAiChatStore, type Chat } from "@/stores/aiChatStore";
import { useAiWidgetStore, type AiNews, type AiStatus } from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { currentStep } from "./replySteps";

const SLOW_AFTER_MS = 30_000;
const NEWS_LENGTH = 160;

/** What the Island shows for each chat: `ask:<callId>`, `run:<detail>`, or `ended` */
const island = new Map<string, string>();
/** Chats whose reply ended while they weren't on screen, newest last */
const unread = new Set<string>();
/** Set while the widget opens for one chat, so it doesn't pick another */
let opensChat = false;

const isOnAiPage = () => {
  const { tabs, activeTabId } = useAppTabStore.getState();
  return tabs.some((tab) => tab.id === activeTabId && tab.type === "ai");
};

/** Whether some chat is on screen, on its page or in the widget */
const isChatVisible = () => isOnAiPage() || useAiWidgetStore.getState().open;
const isSeen = (id: string) => id === useAiChatStore.getState().activeId && isChatVisible();

function showChat(id: string) {
  useAiChatStore.getState().selectChat(id);
  if (isOnAiPage()) return;
  opensChat = true;
  useAiWidgetStore.getState().setOpen(true);
  opensChat = false;
}

/** The first line of an answer, without its Markdown. */
function firstLine(text: string) {
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) continue;
    const plain = line
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (/[\p{L}\p{N}]/u.test(plain)) return plain.slice(0, NEWS_LENGTH);
  }
  return "";
}

function newsOf(id: string, { messages, notice }: Chat): AiNews | null {
  const last = messages[messages.length - 1];
  const text = !notice && last?.role === "assistant" ? firstLine(last.content) : "";
  return text ? { chatId: id, text, open: () => showChat(id) } : null;
}

const activityId = (chatId: string) => `ai:${chatId}`;
const titleOf = (id: string) => useAiChatStore.getState().conversations?.find((c) => c.id === id)?.title;

/** `ended` is the chat whose reply has just ended by itself. Each chat has its own activity. */
function updateIsland(ended?: string) {
  const { chats, stop } = useAiChatStore.getState();
  const { startActivity, updateActivity, finishActivity, failActivity, askActivity, dismissActivity } =
    useActivityStore.getState();
  const visible = isChatVisible();

  for (const id of new Set([...Object.keys(chats), ...island.keys()])) {
    const chat = chats[id] as Chat | undefined;
    const activity = activityId(id);
    const shown = island.get(id);
    const open = () => showChat(id);
    const pending = chat?.run?.approval;

    if (pending && !isSeen(id)) {
      const key = `ask:${pending.callId}`;
      if (shown === key) continue;
      island.set(id, key);
      askActivity(activity, {
        title: "Badami AI needs your OK",
        detail: pending.approval.title,
        action: { label: "Show", run: open },
        onOpen: open,
      });
    } else if (chat?.run && !visible) {
      const { count, label } = currentStep(chat.messages);
      const detail = [titleOf(id), label ? `step ${count}: ${label}` : "thinking"].filter(Boolean).join(", ");
      const text = detail.charAt(0).toUpperCase() + detail.slice(1);
      const key = `run:${text}`;
      if (shown === key) continue;
      if (shown?.startsWith("run:")) updateActivity(activity, { detail: text });
      else {
        startActivity({
          id: activity,
          title: "Badami AI is working",
          detail: text,
          slowAfterMs: SLOW_AFTER_MS,
          slowDetail: "Still working on your answer",
          onOpen: open,
          onCancel: () => stop(id),
        });
      }
      island.set(id, key);
    } else if (id === ended && chat && !visible) {
      island.set(id, "ended");
      if (chat.notice) {
        failActivity(activity, {
          title: "Badami AI couldn't finish",
          detail: chat.notice.title,
          action: { label: "Open chat", run: open },
          onOpen: open,
        });
      } else {
        finishActivity(activity, { title: "Badami AI is done", detail: titleOf(id) ?? "Your answer is ready", onOpen: open });
      }
    } else if (shown && (visible || shown !== "ended" || !chat)) {
      island.delete(id);
      dismissActivity(activity);
    }
  }
}

function update(ended?: string) {
  const { chats } = useAiChatStore.getState();
  updateIsland(ended);

  for (const id of unread) if (!chats[id] || isSeen(id)) unread.delete(id);
  const runs = Object.values(chats).flatMap(({ run }) => run ?? []);
  const status: AiStatus = runs.some((run) => run.approval)
    ? "waiting"
    : runs.length > 0
      ? "running"
      : unread.size > 0
        ? "unseen"
        : "idle";

  const before = useAiWidgetStore.getState();
  let { news } = before;
  if (isChatVisible() || (news && !chats[news.chatId])) news = null;
  else if (ended && chats[ended]) news = newsOf(ended, chats[ended]) ?? news;
  const sameUnread =
    before.unread.length === unread.size && before.unread.every((id) => unread.has(id));
  if (before.status !== status || !sameUnread || before.news !== news) {
    useAiWidgetStore.setState({
      status,
      unread: sameUnread ? before.unread : [...unread],
      news,
    });
  }
}

// For as long as the app runs: a reply goes on after its page is closed.
useAiChatStore.subscribe((state, before) => {
  if (state.chats === before.chats && state.activeId === before.activeId) return;
  let ended: string | undefined;
  for (const [id, chat] of Object.entries(state.chats)) {
    const run = before.chats[id]?.run;
    // The user knows about a reply they stopped.
    if (!run || chat.run || run.stopping) continue;
    ended = id;
    unread.delete(id);
    unread.add(id);
  }
  update(ended);
});
useAppTabStore.subscribe(() => update());
useAiWidgetStore.subscribe((state, before) => {
  if (state.open === before.open) return;
  if (state.open && !opensChat) {
    // Opened to answer the question or to see the new reply, so not another chat
    const { chats, activeId, selectChat } = useAiChatStore.getState();
    const waiting = Object.keys(chats).filter((id) => chats[id].run?.approval);
    const target = waiting.length > 0 ? waiting : [...unread];
    if (target.length > 0 && !target.includes(activeId)) selectChat(target[target.length - 1]);
  }
  update();
});
