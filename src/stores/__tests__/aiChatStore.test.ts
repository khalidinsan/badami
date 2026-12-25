import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiMessageRow } from "@/types/db";

type StreamOptions = { signal: AbortSignal; onText: (text: string) => void };
type Reply = { content: string | null; tool_calls?: unknown[] };

const rows: AiMessageRow[] = [];
const streams: (StreamOptions & { resolve: (r: Reply) => void; reject: (e: unknown) => void })[] = [];

vi.mock("@/lib/aiClient", () => ({
  streamChat: (options: StreamOptions) =>
    new Promise<Reply>((resolve, reject) => {
      if (options.signal.aborted) return reject(options.signal.reason);
      options.signal.addEventListener("abort", () => reject(options.signal.reason));
      streams.push({ ...options, resolve, reject });
    }),
}));
vi.mock("@/lib/aiTools", () => ({ AI_TOOLS: [], executeTool: vi.fn(async () => "{}") }));
vi.mock("@/lib/aiProviders", () => ({
  getAiConfig: () => ({ providers: [], activeModels: ["p:m"], defaultModel: "p:m" }),
}));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ getSetting: () => "" }) },
}));
vi.mock("@/lib/errors", () => ({ errorText: String, toastError: vi.fn() }));
vi.mock("@/db/queries/ai", () => ({
  getConversations: vi.fn(async () => []),
  getConversationById: vi.fn(async () => undefined),
  createConversation: vi.fn(async () => {}),
  updateConversation: vi.fn(async () => {}),
  deleteConversation: vi.fn(async () => {}),
  deleteMessage: vi.fn(async (id: string) => {
    rows.splice(rows.findIndex((r) => r.id === id), 1);
  }),
  getMessages: vi.fn(async (id: string) => rows.filter((r) => r.conversation_id === id)),
  createMessage: vi.fn(async (data: Partial<AiMessageRow>) => {
    rows.push({ tool_calls: null, tool_call_id: null, ...data } as AiMessageRow);
  }),
}));

const { useAiChatStore } = await import("@/stores/aiChatStore");
const aiQueries = await import("@/db/queries/ai");
const { executeTool } = await import("@/lib/aiTools");
const store = () => useAiChatStore.getState();

/** Send a message in a blank chat and wait until the model is asked. */
async function ask(text: string) {
  store().newChat();
  const id = store().activeId;
  const count = streams.length;
  store().setDraft(id, text);
  const sent = store().send(id);
  await vi.waitFor(() => expect(streams.length).toBe(count + 1));
  return { id, sent, stream: streams[count] };
}

beforeEach(() => {
  rows.length = 0;
  streams.length = 0;
  vi.clearAllMocks();
});

describe("aiChatStore", () => {
  it("keeps two replies at once in their own chats", async () => {
    const a = await ask("question a");
    const b = await ask("question b");
    expect(store().activeId).toBe(b.id);

    b.stream.resolve({ content: "answer b" });
    a.stream.resolve({ content: "answer a" });
    await Promise.all([a.sent, b.sent]);

    expect(store().chats[a.id].messages.map((m) => m.content)).toEqual(["question a", "answer a"]);
    expect(store().chats[b.id].messages.map((m) => m.content)).toEqual(["question b", "answer b"]);
    expect(rows.find((r) => r.content === "answer a")?.conversation_id).toBe(a.id);
  });

  it("does not touch the message list for new text", async () => {
    const { id, sent, stream } = await ask("hi");
    const before = store().chats[id].messages;
    stream.onText("Hel");
    stream.onText("lo");
    expect(store().chats[id].messages).toBe(before);
    expect(store().chats[id].run?.text).toBe("Hello");
    stream.resolve({ content: "Hello" });
    await sent;
  });

  it("saves the partial reply when stopped", async () => {
    const { id, sent, stream } = await ask("hi");
    stream.onText("Half");
    store().stop(id);
    expect(store().chats[id].run?.stopping).toBe(true);
    await sent;
    expect(store().chats[id]).toMatchObject({ run: null, notice: null });
    expect(store().chats[id].messages[1]).toMatchObject({ content: "Half", cut: "stopped" });
    expect(rows[1].content).toContain("Half");
  });

  it("starts no further tools after a stop", async () => {
    const { id, sent, stream } = await ask("hi");
    vi.mocked(executeTool).mockImplementationOnce(async () => {
      store().stop(id);
      return "{}";
    });
    const call = (callId: string) => ({ id: callId, function: { name: "create_task", arguments: "{}" } });
    stream.resolve({ content: null, tool_calls: [call("1"), call("2")] });
    await sent;
    expect(executeTool).toHaveBeenCalledTimes(1);
  });

  it("retries a failed reply without repeating the question", async () => {
    const { id, sent, stream } = await ask("hi");
    stream.onText("Half");
    stream.reject(new Error("dropped"));
    await sent;
    expect(store().chats[id].messages[1]).toMatchObject({ content: "Half", cut: "interrupted" });
    expect(store().chats[id].notice?.retryLabel).toBeTruthy();

    const retried = store().retry(id);
    await vi.waitFor(() => expect(streams.length).toBe(2));
    streams[1].resolve({ content: "Whole" });
    await retried;
    expect(store().chats[id].messages.map((m) => m.content)).toEqual(["hi", "Whole"]);
    expect(rows.map((r) => r.content)).toEqual(["hi", "Whole"]);
  });

  it("gives the text back when the message can't be saved", async () => {
    vi.mocked(aiQueries.createMessage).mockRejectedValueOnce("disk full");
    store().newChat();
    const id = store().activeId;
    store().setDraft(id, "hi");
    await store().send(id);
    expect(store().chats[id]).toMatchObject({ draft: "hi", messages: [], run: null });
  });

  it("deletes a chat only after its reply has settled", async () => {
    const { id, stream } = await ask("hi");
    stream.onText("Half");
    vi.mocked(aiQueries.deleteConversation).mockImplementationOnce(async () => {
      expect(store().chats[id].run).toBeNull();
      expect(rows).toHaveLength(2);
    });
    await store().deleteChat(id);
    expect(aiQueries.deleteConversation).toHaveBeenCalledWith(id);
    expect(store().chats[id]).toBeUndefined();
    expect(store().activeId).toBe(store().newId);
  });
});
