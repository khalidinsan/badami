import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import * as aiQueries from "@/db/queries/ai";
import {
  addView,
  CONTINUE_MESSAGE,
  CUT_MARKS,
  fitHistory,
  historyBudget,
  newActivity,
  isEmptyResult,
  resultError,
  systemPrompt,
  toApiMessages,
  toChatMessages,
  toolRowContent,
  type ChatMessage,
  type ToolActivity,
} from "@/lib/aiChat";
import { outputLimit, streamChat, type AiMessage, type AiToolCall } from "@/lib/aiClient";
import { describeAiError } from "@/lib/aiErrors";
import { callsToStore, isFromVault, withoutVaultData } from "@/lib/aiPrivacy";
import { getAiConfig, getCachedModel, parseModelRef, type AiConfig } from "@/lib/aiProviders";
import { executeTool, toolsFor, type ToolResult } from "@/lib/aiTools";
import type { Approval } from "@/lib/aiTools/types";
import { AiError } from "@/lib/aiTransport";
import { getCurrentView } from "@/lib/currentView";
import { now } from "@/lib/dateUtils";
import { errorText, toastError } from "@/lib/errors";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { AiConversationRow } from "@/types/db";

/** Model turns per reply before asking the user whether to go on. */
const MAX_STEPS = 30;

/** Shown below the messages when the last question has no complete answer. */
export interface ChatNotice {
  title: string;
  detail?: string;
  /** The fix is in Settings → AI assistant */
  settings?: boolean;
  /** Label of the button that runs the reply again, when that can help */
  retryLabel?: string;
}

const CUT_NOTICE: ChatNotice = {
  title: "The reply reached the model's length limit",
  retryLabel: "Continue",
};

/** For a call in a cut reply. The model cannot see which part of it is missing. */
const CUT_CALL: ToolResult = {
  status: "failed",
  content: JSON.stringify({
    error:
      "Not run: the reply reached the length limit, so this call may be incomplete. Split the work into smaller calls.",
  }),
};

/** A tool that waits for the user's permission. */
export interface PendingApproval {
  callId: string;
  approval: Approval;
}

interface ChatRun {
  controller: AbortController;
  /** Resolves when nothing of this run is left, tools included */
  done: Promise<void>;
  stopping: boolean;
  /** The reply so far. Kept out of `messages`, so new text does not touch the list. */
  text: string;
  approval: PendingApproval | null;
  /** When the tool that runs now started, without the time it waited for an answer */
  stepStartedAt: number | null;
}

export interface Chat {
  messages: ChatMessage[];
  load: "loading" | "ready" | "error";
  loadError?: unknown;
  draft: string;
  /** Picked for this chat. Null follows the default from Settings. */
  model: string | null;
  /** Set while a message is being sent and answered */
  run: ChatRun | null;
  notice: ChatNotice | null;
  deleting: boolean;
}

export interface ApprovalAnswer {
  /** What the user typed in the card. Goes to the tool and nowhere else. */
  inputs: Record<string, string>;
  /** Allow the same for the rest of this chat */
  remember: boolean;
}

interface AiChatState {
  /** Null until the first load */
  conversations: AiConversationRow[] | null;
  listError: unknown;
  chats: Record<string, Chat>;
  activeId: string;
  /** The blank chat. It is saved as a conversation with its first message. */
  newId: string;

  loadConversations: () => Promise<void>;
  loadMessages: (id: string) => Promise<void>;
  /** Pick up changes that a sync brought in */
  refresh: () => void;
  selectChat: (id: string) => void;
  newChat: () => void;
  setDraft: (id: string, draft: string) => void;
  pickModel: (id: string, model: string) => void;
  send: (id: string) => Promise<void>;
  /** Answer the last question again, or continue an unfinished reply */
  retry: (id: string) => Promise<void>;
  /**
   * Replace a user message, drop everything after it, and ask again. Rejects
   * when that can't be saved, and then nothing has changed.
   */
  editMessage: (id: string, messageId: string, text: string) => Promise<void>;
  /** Drop the last answer and ask again. Rejects like `editMessage`. */
  regenerate: (id: string) => Promise<void>;
  /** Null refuses */
  answerApproval: (id: string, answer: ApprovalAnswer | null) => void;
  /** Rejects with the reason when the change can't be undone. */
  undoChange: (id: string, callId: string) => Promise<void>;
  stop: (id: string) => void;
  /** Rejects when it can't be saved, and then the old title is back. */
  renameChat: (id: string, title: string) => Promise<void>;
  /** Rejects when it is still there */
  deleteChat: (id: string) => Promise<void>;
}

/** The model of a chat: the one picked for it while that is active, or the default. */
export function resolveModel(config: AiConfig, picked: string | null): string | null {
  const active = config.activeModels.find(
    // Older versions saved the model without its provider.
    (ref) => ref === picked || parseModelRef(ref).model === picked,
  );
  return active ?? config.defaultModel;
}

function emptyChat(load: Chat["load"]): Chat {
  return { messages: [], load, draft: "", model: null, run: null, notice: null, deleting: false };
}

/** What it takes to undo a change. Lost when the app closes. */
interface UndoEntry {
  undo: () => Promise<void>;
  busy: boolean;
  /** The saved result, which has to tell the model about the undo */
  rowId: string;
  message: AiMessage;
  /** What the saved result says, which can be less than the model got */
  stored: { content: string; change?: ToolResult["change"] };
}

/** A turn whose tools are running */
interface Turn {
  id: string;
  calls: AiToolCall[];
  /** The calls as they are saved, when some of their arguments are left out */
  stored: AiToolCall[] | null;
}

const UNDONE = "[The user has undone this change. It is no longer in effect.]";

/** By `callId` */
const undos = new Map<string, UndoEntry>();
/** Settles the open approval of a chat */
const answers = new Map<string, (answer: ApprovalAnswer | null) => void>();
/** Keys the user allowed for the rest of a chat */
const allowed = new Map<string, Set<string>>();

function forgetUndos(messages: ChatMessage[]) {
  for (const activity of messages.flatMap((m) => m.activities ?? [])) undos.delete(activity.callId);
}

let listRequest = 0;
const firstId = uuidv4();

export const useAiChatStore = create<AiChatState>((set, get) => {
  /** Ignores chats that were deleted in the meantime. */
  const patch = (id: string, change: Partial<Chat> | ((chat: Chat) => Partial<Chat>)) =>
    set((s) => {
      const chat = s.chats[id];
      if (!chat) return s;
      const next = typeof change === "function" ? change(chat) : change;
      return { chats: { ...s.chats, [id]: { ...chat, ...next } } };
    });

  const patchRun = (id: string, signal: AbortSignal, change: Partial<ChatRun>) =>
    patch(id, ({ run }) =>
      run?.controller.signal === signal ? { run: { ...run, ...change } } : {},
    );

  const patchMessage = (
    id: string,
    messageId: string,
    change: (message: ChatMessage) => Partial<ChatMessage>,
  ) =>
    patch(id, (chat) => ({
      messages: chat.messages.map((m) => (m.id === messageId ? { ...m, ...change(m) } : m)),
    }));

  const patchActivity = (id: string, callId: string, change: Partial<ToolActivity>) =>
    patch(id, (chat) => ({
      messages: chat.messages.map((m) =>
        m.activities?.some((a) => a.callId === callId)
          ? {
              ...m,
              activities: m.activities.map((a) => (a.callId === callId ? { ...a, ...change } : a)),
            }
          : m,
      ),
    }));

  const currentModel = (id: string) =>
    resolveModel(
      getAiConfig(useSettingsStore.getState().getSetting),
      get().chats[id]?.model ?? null,
    );

  /** Do the work of one run. It returns the notice to leave behind. */
  const startRun = async (
    id: string,
    work: (signal: AbortSignal) => Promise<ChatNotice | null>,
  ) => {
    const controller = new AbortController();
    let settle = () => {};
    const done = new Promise<void>((resolve) => (settle = resolve));
    let notice = get().chats[id].notice;
    patch(id, {
      run: { controller, done, stopping: false, text: "", approval: null, stepStartedAt: null },
      notice: null,
    });
    try {
      notice = await work(controller.signal);
    } finally {
      patch(id, { run: null, notice });
      settle();
    }
  };

  /** Move the streamed text into the list of messages. */
  const append = (id: string, signal: AbortSignal, message: ChatMessage) => {
    patch(id, (chat) => ({ messages: [...chat.messages, message] }));
    patchRun(id, signal, { text: "" });
  };

  const saveReply = async (id: string, message: ChatMessage, tokens?: number): Promise<void> => {
    try {
      await aiQueries.createMessage({
        id: message.id,
        conversation_id: id,
        role: "assistant",
        content: message.content + (message.cut ? CUT_MARKS[message.cut] : ""),
        tokens_used: tokens,
      });
    } catch (err) {
      toastError("Couldn't save the AI reply", err, () => void saveReply(id, message, tokens));
    }
  };

  /** Resolves to what the user typed, or null when they refuse. Rejects on a stop. */
  const askUser = (
    id: string,
    callId: string,
    signal: AbortSignal,
    approval: Approval,
  ): Promise<Record<string, string> | null> => {
    const { remember, destructive, inputs } = approval;
    const key = destructive || inputs?.length ? undefined : remember?.key;
    if (key && allowed.get(id)?.has(key)) return Promise.resolve({});

    return new Promise((resolve, reject) => {
      const close = () => {
        answers.delete(id);
        signal.removeEventListener("abort", onAbort);
        patchRun(id, signal, { approval: null });
      };
      const onAbort = () => {
        close();
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort);
      answers.set(id, (answer) => {
        close();
        if (!answer) return resolve(null);
        if (answer.remember && key) allowed.set(id, (allowed.get(id) ?? new Set()).add(key));
        patchActivity(id, callId, { status: "running" });
        patchRun(id, signal, { stepStartedAt: Date.now() });
        resolve(answer.inputs);
      });
      patchActivity(id, callId, { status: "waiting" });
      patchRun(id, signal, { approval: { callId, approval } });
    });
  };

  /** Run one call and save its result. Rejects when the reply was stopped. */
  const runCall = async (
    id: string,
    turn: Turn,
    index: number,
    signal: AbortSignal,
    cut: boolean,
  ): Promise<AiMessage> => {
    const call = turn.calls[index];
    const activity = newActivity(turn.id, index, call, "running");
    const { callId } = activity;
    patchMessage(id, turn.id, (m) => ({ activities: [...(m.activities ?? []), activity] }));
    patchRun(id, signal, { stepStartedAt: Date.now() });
    const { status, content, change, undo, hasSecret } = cut
      ? CUT_CALL
      : await executeTool(call.function.name, call.function.arguments, {
          signal,
          approve: (approval) => askUser(id, callId, signal, approval),
        });
    const message: AiMessage = { role: "tool", content, tool_call_id: call.id };
    const rowId = uuidv4();
    const fromVault = isFromVault(call, content);
    const stored = fromVault ? withoutVaultData(status, change) : { content, change };
    if (undo) undos.set(callId, { undo, busy: false, rowId, message, stored });
    patchActivity(id, callId, {
      status,
      change,
      canUndo: !!undo,
      error: status === "failed" ? resultError(content) : undefined,
      foundNothing: isEmptyResult(content),
    });
    if (hasSecret) call.function.arguments = "{}";
    const saved = turn.stored;
    if (hasSecret || (saved && !fromVault)) {
      // Now it is known that these arguments can be kept, or that they can't
      if (saved) saved[index] = call;
      await aiQueries.updateMessage(turn.id, { tool_calls: JSON.stringify(saved ?? turn.calls) });
    }
    await aiQueries.createMessage({
      id: rowId,
      conversation_id: id,
      role: "tool",
      content: toolRowContent(stored.content, { status, change: stored.change }),
      tool_call_id: call.id,
    });
    return message;
  };

  const reply = async (
    id: string,
    model: string,
    signal: AbortSignal,
  ): Promise<ChatNotice | null> => {
    let text = "";
    /** The turn whose tools are running */
    let turn: Turn | null = null;
    // Before anything else: the user may move on to another page.
    const view = useAiWidgetStore.getState().shareView ? getCurrentView() : null;
    try {
      const [conversation, rows] = await Promise.all([
        aiQueries.getConversationById(id),
        aiQueries.getMessages(id),
      ]);
      const system = systemPrompt(conversation?.system_prompt);
      const saved = toApiMessages(rows);
      const history = view ? addView(saved, view) : saved;
      if (history[history.length - 1]?.role === "assistant") history.push(CONTINUE_MESSAGE);
      const info = getCachedModel(model);
      const maxTokens = outputLimit(info);

      for (let step = 0; step < MAX_STEPS; step++) {
        const tools = toolsFor(history);
        const budget = historyBudget(
          info?.contextLength,
          maxTokens,
          system.length + JSON.stringify(tools).length,
        );
        const response = await streamChat({
          model,
          messages: [{ role: "system", content: system }, ...fitHistory(history, budget)],
          tools,
          signal,
          temperature: 0.7,
          maxTokens,
          onText: (chunk) => {
            text += chunk;
            patchRun(id, signal, { text });
          },
        });
        const { tool_calls: calls = [], cut = false } = response;
        const message: ChatMessage = {
          id: uuidv4(),
          role: "assistant",
          content: response.content ?? "",
          cut: cut ? "length" : undefined,
        };

        if (calls.length === 0) {
          if (!message.content.trim()) {
            throw cut
              ? new AiError("The reply reached the length limit.", { code: "length" })
              : new AiError("The model sent an empty reply.", { code: "empty" });
          }
          text = "";
          append(id, signal, message);
          await saveReply(id, message, response.usage?.total_tokens);
          return cut ? CUT_NOTICE : null;
        }

        const stored = callsToStore(calls);
        await aiQueries.createMessage({
          id: message.id,
          conversation_id: id,
          role: "assistant",
          content: message.content + (cut ? CUT_MARKS.length : ""),
          tool_calls: JSON.stringify(stored ?? calls),
        });
        text = "";
        append(id, signal, { ...message, activities: [] });
        turn = { id: message.id, calls, stored };
        history.push({
          role: "assistant",
          content: response.content,
          tool_calls: calls,
          raw: response.raw,
        });

        for (const index of calls.keys()) {
          signal.throwIfAborted();
          history.push(await runCall(id, turn, index, signal, cut));
        }
        turn = null;
        if (cut) return CUT_NOTICE;
      }
      return {
        title: `Paused after ${MAX_STEPS} steps`,
        detail: "The assistant is not done with this request yet.",
        retryLabel: "Continue",
      };
    } catch (err) {
      const stopped = signal.aborted;
      if (turn) {
        const { id: messageId, calls } = turn;
        patchMessage(id, messageId, ({ activities = [] }) => ({
          activities: calls.map((call, index) => {
            const activity = activities[index];
            return activity && activity.status !== "running" && activity.status !== "waiting"
              ? activity
              : newActivity(messageId, index, call, "stopped");
          }),
        }));
      }
      const partial = text.trim() !== "";
      if (partial) {
        const message: ChatMessage = {
          id: uuidv4(),
          role: "assistant",
          content: text,
          cut: stopped ? "stopped" : "interrupted",
        };
        append(id, signal, message);
        await saveReply(id, message);
      }
      if (stopped) return partial ? null : { title: "You stopped this reply", retryLabel: "Try again" };
      console.error("AI reply failed", err);
      return { ...describeAiError(err), retryLabel: "Try again" };
    }
  };

  /** Drop everything after a user message, which can get a new text, and answer it again. */
  const askAgain = async (id: string, messageId: string, newText?: string) => {
    const chat = get().chats[id];
    const model = currentModel(id);
    const question = chat?.messages.find((m) => m.id === messageId && m.role === "user");
    if (!question || !model || chat.run || chat.deleting) return;

    await startRun(id, async (signal) => {
      const rows = await aiQueries.getMessages(id);
      const index = rows.findIndex((row) => row.id === messageId);
      if (index === -1) throw new Error("This message no longer exists.");
      const { content, created_at } = rows[index];
      if (newText !== undefined) {
        await aiQueries.updateMessage(messageId, { content: newText, created_at: now() });
      }
      try {
        await aiQueries.deleteMessages(rows.slice(index + 1).map((row) => row.id));
      } catch (err) {
        if (newText !== undefined) await aiQueries.updateMessage(messageId, { content, created_at });
        throw err;
      }
      patch(id, ({ messages }) => {
        const end = messages.findIndex((m) => m.id === messageId);
        forgetUndos(messages.slice(end));
        return {
          messages: [
            ...messages.slice(0, end),
            newText === undefined ? messages[end] : { ...messages[end], content: newText },
          ],
        };
      });
      return reply(id, model, signal);
    });
  };

  return {
    conversations: null,
    listError: null,
    chats: { [firstId]: emptyChat("ready") },
    activeId: firstId,
    newId: firstId,

    loadConversations: async () => {
      const request = ++listRequest;
      set({ listError: null });
      try {
        const conversations = await aiQueries.getConversations();
        if (request === listRequest) set({ conversations });
      } catch (err) {
        console.error("Couldn't load AI chats", err);
        if (request === listRequest) set({ listError: err });
      }
    },

    loadMessages: async (id) => {
      const before = get().chats[id]?.messages;
      const isFirst = get().chats[id]?.load !== "ready";
      if (isFirst) patch(id, { load: "loading" });
      try {
        const [rows, conversation] = await Promise.all([
          aiQueries.getMessages(id),
          isFirst ? aiQueries.getConversationById(id) : undefined,
        ]);
        const { messages, unfinished } = toChatMessages(rows);
        for (const activity of messages.flatMap((m) => m.activities ?? [])) {
          const entry = undos.get(activity.callId);
          if (!entry) continue;
          activity.canUndo = true;
          if (entry.busy) activity.undo = "undoing";
        }
        if (isFirst) patch(id, (chat) => ({ model: chat.model ?? (conversation?.model || null) }));
        patch(id, (chat) =>
          chat.run || chat.messages !== before
            ? {} // a newer message was added while this loaded
            : {
                messages,
                load: "ready",
                notice: unfinished
                  ? (chat.notice ??
                    (messages[messages.length - 1].cut === "length"
                      ? CUT_NOTICE
                      : { title: "The last reply isn't finished", retryLabel: "Try again" }))
                  : chat.notice?.retryLabel
                    ? null
                    : chat.notice,
              },
        );
      } catch (err) {
        console.error("Couldn't load AI messages", err);
        patch(id, (chat) => (chat.load === "ready" ? {} : { load: "error", loadError: err }));
      }
    },

    refresh: () => {
      const { chats, newId, loadConversations, loadMessages } = get();
      void loadConversations();
      for (const id of Object.keys(chats)) if (id !== newId) void loadMessages(id);
    },

    selectChat: (id) => {
      const chat = get().chats[id];
      set((s) => ({
        activeId: id,
        chats: chat ? s.chats : { ...s.chats, [id]: emptyChat("loading") },
      }));
      if (!chat || chat.load === "error") void get().loadMessages(id);
    },

    newChat: () => set((s) => ({ activeId: s.newId })),

    setDraft: (id, draft) => patch(id, { draft }),

    pickModel: (id, model) => {
      patch(id, { model });
      // Changes nothing for the blank chat, which is saved with its model later.
      aiQueries
        .updateConversation(id, { model })
        .catch((err) => toastError("Couldn't save the model for this chat", err));
    },

    send: async (id) => {
      const chat = get().chats[id];
      const content = chat?.draft.trim();
      const model = currentModel(id);
      if (!content || !model || chat.run || chat.deleting || chat.load !== "ready") return;

      await startRun(id, async (signal) => {
        const message: ChatMessage = { id: uuidv4(), role: "user", content };
        patch(id, (c) => ({ draft: "", messages: [...c.messages, message] }));
        try {
          const title = content.slice(0, 50);
          if (id === get().newId) {
            await aiQueries.createConversation({ id, title, model: chat.model ?? "" });
            const newId = uuidv4();
            set((s) => ({ newId, chats: { ...s.chats, [newId]: emptyChat("ready") } }));
          } else if (get().conversations?.find((c) => c.id === id)?.title === "New Chat") {
            // Older versions saved a chat before its first message.
            await aiQueries.updateConversation(id, { title });
          }
          await aiQueries.createMessage({
            id: message.id,
            conversation_id: id,
            role: "user",
            content,
          });
        } catch (err) {
          console.error("Couldn't save the message", err);
          patch(id, (c) => ({
            draft: c.draft ? `${content}\n${c.draft}` : content,
            messages: c.messages.filter((m) => m.id !== message.id),
          }));
          return { title: "Your message wasn't sent", detail: errorText(err) };
        } finally {
          void get().loadConversations();
        }
        return reply(id, model, signal);
      });
    },

    retry: async (id) => {
      const chat = get().chats[id];
      const model = currentModel(id);
      if (!chat || !model || chat.run || chat.deleting) return;

      await startRun(id, async (signal) => {
        // The new reply replaces what is left of a failed one.
        const last = chat.messages[chat.messages.length - 1];
        if (last?.cut === "interrupted") {
          try {
            await aiQueries.deleteMessages([last.id]);
          } catch (err) {
            return { title: "Couldn't try again", detail: errorText(err), retryLabel: "Try again" };
          }
          patch(id, (c) => ({ messages: c.messages.filter((m) => m.id !== last.id) }));
        }
        return reply(id, model, signal);
      });
    },

    editMessage: async (id, messageId, text) => {
      const content = text.trim();
      if (content) await askAgain(id, messageId, content);
    },

    regenerate: async (id) => {
      const question = get().chats[id]?.messages.filter((m) => m.role === "user").pop();
      if (question) await askAgain(id, question.id);
    },

    answerApproval: (id, answer) => answers.get(id)?.(answer),

    undoChange: async (id, callId) => {
      const entry = undos.get(callId);
      if (!entry || entry.busy) return;
      entry.busy = true;
      patchActivity(id, callId, { undo: "undoing" });
      try {
        await entry.undo();
      } catch (err) {
        entry.busy = false;
        patchActivity(id, callId, { undo: undefined });
        throw err;
      }
      undos.delete(callId);
      patchActivity(id, callId, { undo: "undone", canUndo: false });

      const { rowId, message, stored } = entry;
      // The same object is in the history of a reply that is still running.
      // First, because a long result loses its end when the chat gets too long.
      message.content = `${UNDONE}\n${message.content}`;
      const content = toolRowContent(`${UNDONE}\n${stored.content}`, {
        status: "done",
        change: stored.change,
        undone: true,
      });
      const save = (): Promise<void> =>
        aiQueries
          .updateMessage(rowId, { content })
          .catch((err) => toastError("Couldn't save in the chat that this was undone", err, save));
      await save();
    },

    stop: (id) => {
      const run = get().chats[id]?.run;
      if (!run) return;
      patchRun(id, run.controller.signal, { stopping: true });
      run.controller.abort();
    },

    renameChat: async (id, title) => {
      const name = title.trim();
      const old = get().conversations?.find((c) => c.id === id)?.title;
      if (!name || name === old) return;
      const show = (shown: string) =>
        set((s) => ({
          conversations:
            s.conversations?.map((c) => (c.id === id ? { ...c, title: shown } : c)) ?? null,
        }));
      show(name);
      try {
        await aiQueries.updateConversation(id, { title: name });
      } catch (err) {
        if (old !== undefined) show(old);
        throw err;
      }
    },

    deleteChat: async (id) => {
      patch(id, { deleting: true });
      get().stop(id);
      await get().chats[id]?.run?.done;
      try {
        await aiQueries.deleteConversation(id);
      } catch (err) {
        patch(id, { deleting: false });
        throw err;
      }
      forgetUndos(get().chats[id]?.messages ?? []);
      allowed.delete(id);
      set((s) => {
        const chats = { ...s.chats };
        delete chats[id];
        return {
          chats,
          conversations: s.conversations?.filter((c) => c.id !== id) ?? null,
          activeId: s.activeId === id ? s.newId : s.activeId,
        };
      });
      void get().loadConversations();
    },
  };
});
