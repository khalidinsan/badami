import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import * as aiQueries from "@/db/queries/ai";
import {
  CUT_MARKS,
  systemPrompt,
  toApiMessages,
  toChatMessages,
  type ChatMessage,
} from "@/lib/aiChat";
import { streamChat } from "@/lib/aiClient";
import { describeAiError } from "@/lib/aiErrors";
import { getAiConfig, type AiConfig } from "@/lib/aiProviders";
import { AI_TOOLS, executeTool } from "@/lib/aiTools";
import { AiError } from "@/lib/aiTransport";
import { errorText, toastError } from "@/lib/errors";
import { useSettingsStore } from "@/stores/settingsStore";
import type { AiConversationRow } from "@/types/db";

/** Model turns per reply before asking the user whether to go on. */
const MAX_STEPS = 10;

/** Shown below the messages when the last question has no complete answer. */
export interface ChatNotice {
  title: string;
  detail?: string;
  /** The fix is in Settings → AI Assistant */
  settings?: boolean;
  /** Label of the button that runs the reply again, when that can help */
  retryLabel?: string;
}

interface ChatRun {
  controller: AbortController;
  /** Resolves when nothing of this run is left, tools included */
  done: Promise<void>;
  stopping: boolean;
  /** The reply so far. Kept out of `messages`, so new text does not touch the list. */
  text: string;
}

export interface Chat {
  messages: ChatMessage[];
  load: "loading" | "ready" | "error";
  loadError?: unknown;
  draft: string;
  /** Set while a message is being sent and answered */
  run: ChatRun | null;
  notice: ChatNotice | null;
  deleting: boolean;
}

interface AiChatState {
  /** Null until the first load */
  conversations: AiConversationRow[] | null;
  listError: unknown;
  chats: Record<string, Chat>;
  activeId: string;
  /** The blank chat. It is saved as a conversation with its first message. */
  newId: string;
  /** Null follows the default from Settings */
  pickedModel: string | null;

  loadConversations: () => Promise<void>;
  loadMessages: (id: string) => Promise<void>;
  /** Pick up changes that a sync brought in */
  refresh: () => void;
  selectChat: (id: string) => void;
  newChat: () => void;
  setDraft: (id: string, draft: string) => void;
  pickModel: (model: string) => void;
  send: (id: string) => Promise<void>;
  /** Answer the last question again, or continue an unfinished reply */
  retry: (id: string) => Promise<void>;
  stop: (id: string) => void;
  deleteChat: (id: string) => Promise<void>;
}

/** The model new messages go to: the one picked in the chat, or the default. */
export function resolveModel(config: AiConfig, picked: string | null): string | null {
  return picked && config.activeModels.includes(picked) ? picked : config.defaultModel;
}

function emptyChat(load: Chat["load"]): Chat {
  return { messages: [], load, draft: "", run: null, notice: null, deleting: false };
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

  const currentModel = () =>
    resolveModel(getAiConfig(useSettingsStore.getState().getSetting), get().pickedModel);

  /** Do the work of one run. It returns the notice to leave behind. */
  const startRun = async (
    id: string,
    work: (signal: AbortSignal) => Promise<ChatNotice | null>,
  ) => {
    const controller = new AbortController();
    let settle = () => {};
    const done = new Promise<void>((resolve) => (settle = resolve));
    patch(id, { run: { controller, done, stopping: false, text: "" }, notice: null });
    let notice: ChatNotice | null = null;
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

  const reply = async (
    id: string,
    model: string,
    signal: AbortSignal,
  ): Promise<ChatNotice | null> => {
    let text = "";
    try {
      const [conversation, rows] = await Promise.all([
        aiQueries.getConversationById(id),
        aiQueries.getMessages(id),
      ]);
      const messages = [
        { role: "system", content: systemPrompt(conversation?.system_prompt) },
        ...toApiMessages(rows),
      ];

      for (let step = 0; step < MAX_STEPS; step++) {
        const response = await streamChat({
          model,
          messages,
          tools: AI_TOOLS,
          signal,
          temperature: 0.7,
          maxTokens: 2048,
          onText: (chunk) => {
            text += chunk;
            patchRun(id, signal, { text });
          },
        });
        const calls = response.tool_calls ?? [];
        const message: ChatMessage = {
          id: uuidv4(),
          role: "assistant",
          content: response.content ?? "",
        };

        if (calls.length === 0) {
          if (!message.content.trim()) {
            throw new AiError("The model sent an empty reply.", { code: "empty" });
          }
          text = "";
          append(id, signal, message);
          await saveReply(id, message, response.usage?.total_tokens);
          return null;
        }

        text = "";
        append(id, signal, { ...message, tools: calls.map((call) => call.function.name) });
        await aiQueries.createMessage({
          id: message.id,
          conversation_id: id,
          role: "assistant",
          content: message.content,
          tool_calls: JSON.stringify(calls),
        });
        messages.push({ role: "assistant", ...response });

        for (const call of calls) {
          signal.throwIfAborted();
          const result = await runTool(call.function.name, call.function.arguments);
          await aiQueries.createMessage({
            conversation_id: id,
            role: "tool",
            content: result,
            tool_call_id: call.id,
          });
          messages.push({ role: "tool", content: result, tool_call_id: call.id });
        }
      }
      return {
        title: `Paused after ${MAX_STEPS} steps`,
        detail: "The assistant is not done with this request yet.",
        retryLabel: "Continue",
      };
    } catch (err) {
      const stopped = signal.aborted;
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

  return {
    conversations: null,
    listError: null,
    chats: { [firstId]: emptyChat("ready") },
    activeId: firstId,
    newId: firstId,
    pickedModel: null,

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
      patch(id, (chat) => (chat.load === "ready" ? {} : { load: "loading" }));
      try {
        const { messages, unfinished } = toChatMessages(await aiQueries.getMessages(id));
        patch(id, (chat) =>
          chat.run || chat.messages !== before
            ? {} // a newer message was added while this loaded
            : {
                messages,
                load: "ready",
                notice: unfinished
                  ? (chat.notice ?? { title: "The last reply isn't finished", retryLabel: "Try again" })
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

    pickModel: (model) => set({ pickedModel: model }),

    send: async (id) => {
      const chat = get().chats[id];
      const content = chat?.draft.trim();
      const model = currentModel();
      if (!content || !model || chat.run || chat.deleting || chat.load !== "ready") return;

      await startRun(id, async (signal) => {
        const message: ChatMessage = { id: uuidv4(), role: "user", content };
        patch(id, (c) => ({ draft: "", messages: [...c.messages, message] }));
        try {
          const title = content.slice(0, 50);
          if (id === get().newId) {
            await aiQueries.createConversation({ id, title, model });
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
      const model = currentModel();
      if (!chat || !model || chat.run || chat.deleting) return;

      await startRun(id, async (signal) => {
        // The new reply replaces what is left of a failed one.
        const last = chat.messages[chat.messages.length - 1];
        if (last?.cut === "interrupted") {
          try {
            await aiQueries.deleteMessage(last.id);
          } catch (err) {
            return { title: "Couldn't try again", detail: errorText(err), retryLabel: "Try again" };
          }
          patch(id, (c) => ({ messages: c.messages.filter((m) => m.id !== last.id) }));
        }
        return reply(id, model, signal);
      });
    },

    stop: (id) => {
      const run = get().chats[id]?.run;
      if (!run) return;
      patchRun(id, run.controller.signal, { stopping: true });
      run.controller.abort();
    },

    deleteChat: async (id) => {
      patch(id, { deleting: true });
      get().stop(id);
      await get().chats[id]?.run?.done;
      try {
        await aiQueries.deleteConversation(id);
      } catch (err) {
        patch(id, { deleting: false });
        toastError("Couldn't delete the chat", err, () => void get().deleteChat(id));
        return;
      }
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

function runTool(name: string, json: string): Promise<string> | string {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(json || "{}");
  } catch {
    return JSON.stringify({ error: "The arguments are not valid JSON" });
  }
  return executeTool(name, args);
}
