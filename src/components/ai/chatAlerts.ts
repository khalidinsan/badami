import { useActivityStore } from "@/stores/activityStore";
import { useAiChatStore, type Chat } from "@/stores/aiChatStore";
import { useAiWidgetStore, type AiNews, type AiStatus } from "@/stores/aiWidgetStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { currentStep } from "./replySteps";

const ISLAND_ID = "ai";
const SLOW_AFTER_MS = 30_000;
const NEWS_LENGTH = 160;

/** What the Island shows for the chats: `ask:<callId>`, `run:<detail>`, or `ended` */
let island: string | null = null;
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

/** `ended` is the chat whose reply has just ended by itself. */
function updateIsland(ended?: string) {
  const { chats } = useAiChatStore.getState();
  const { startActivity, updateActivity, finishActivity, failActivity, askActivity, dismissActivity } =
    useActivityStore.getState();

  for (const [id, { run }] of Object.entries(chats)) {
    const pending = run?.approval;
    if (!pending || isSeen(id)) continue;
    const key = `ask:${pending.callId}`;
    if (island === key) return;
    island = key;
    const open = () => showChat(id);
    askActivity(ISLAND_ID, {
      title: "Badami AI needs your OK",
      detail: pending.approval.title,
      action: { label: "Review", run: open },
      onOpen: open,
    });
    return;
  }

  const visible = isChatVisible();
  const running = Object.keys(chats).filter((id) => chats[id].run);
  if (running.length > 0 && !visible) {
    const { count, label } = currentStep(chats[running[0]].messages);
    const detail =
      running.length > 1
        ? `${running.length} answers in progress`
        : label
          ? `Step ${count}: ${label}`
          : "Thinking";
    const key = `run:${detail}`;
    if (island === key) return;
    if (island?.startsWith("run:")) updateActivity(ISLAND_ID, { detail });
    else {
      startActivity({
        id: ISLAND_ID,
        title: "Badami AI is working",
        detail,
        slowAfterMs: SLOW_AFTER_MS,
        slowDetail: "Still working on your answer",
        onOpen: () => {
          // The first one may have ended since.
          const { chats: now } = useAiChatStore.getState();
          const id = Object.keys(now).find((key) => now[key].run);
          if (id) showChat(id);
        },
        onCancel: () => {
          const state = useAiChatStore.getState();
          for (const [id, { run }] of Object.entries(state.chats)) if (run) state.stop(id);
        },
      });
    }
    island = key;
    return;
  }

  if (ended && chats[ended] && !visible) {
    island = "ended";
    const open = () => showChat(ended);
    const { notice } = chats[ended];
    if (notice) {
      failActivity(ISLAND_ID, {
        title: "Badami AI couldn't finish",
        detail: notice.title,
        action: { label: "Open chat", run: open },
        onOpen: open,
      });
    } else {
      finishActivity(ISLAND_ID, {
        title: "Badami AI is done",
        detail: "Your answer is ready",
        onOpen: open,
      });
    }
  } else if (island && (visible || island !== "ended")) {
    island = null;
    dismissActivity(ISLAND_ID);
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
