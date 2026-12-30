import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiMessage } from "@/lib/aiClient";
import type { ToolHost, ToolResult } from "@/lib/aiTools";
import type { AiConversationRow, AiMessageRow } from "@/types/db";

type StreamOptions = {
  model: string;
  messages: AiMessage[];
  signal: AbortSignal;
  onText: (text: string) => void;
};
type Reply = { content: string | null; tool_calls?: unknown[]; cut?: boolean };

const rows: AiMessageRow[] = [];
const config = { providers: [], activeModels: ["p:m", "p:other"], defaultModel: "p:m" };
const streams: (StreamOptions & { resolve: (r: Reply) => void; reject: (e: unknown) => void })[] = [];

vi.mock("@/lib/aiClient", () => ({
  outputLimit: () => 8192,
  streamChat: (options: StreamOptions) =>
    new Promise<Reply>((resolve, reject) => {
      if (options.signal.aborted) return reject(options.signal.reason);
      options.signal.addEventListener("abort", () => reject(options.signal.reason));
      streams.push({ ...options, resolve, reject });
    }),
}));
vi.mock("@/lib/aiTools", () => ({
  toolsFor: () => [],
  busyLabel: (name: string) => name,
  executeTool: vi.fn(async (): Promise<ToolResult> => ({ status: "done", content: "{}" })),
}));
vi.mock("@/lib/aiProviders", () => ({
  getAiConfig: () => config,
  getCachedModel: () => undefined,
  parseModelRef: (ref: string) => ({ providerId: ref.split(":")[0], model: ref.split(":")[1] }),
}));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ getSetting: () => "" }) },
}));
vi.mock("@/lib/errors", () => ({ errorText: String, toastError: vi.fn() }));
const vault = { has_master_password: 0 };
vi.mock("@/stores/credentialStore", () => ({
  useCredentialStore: { getState: () => ({ vaultConfig: vault }) },
}));
vi.mock("@/db/queries/ai", () => ({
  getConversations: vi.fn(async () => []),
  getConversationById: vi.fn(async (): Promise<AiConversationRow | undefined> => undefined),
  createConversation: vi.fn(async () => {}),
  updateConversation: vi.fn(async () => {}),
  deleteConversation: vi.fn(async () => {}),
  deleteMessages: vi.fn(async (ids: string[]) => {
    for (const id of ids) rows.splice(rows.findIndex((r) => r.id === id), 1);
  }),
  updateMessage: vi.fn(async (id: string, data: Partial<AiMessageRow>) => {
    Object.assign(rows.find((r) => r.id === id)!, data);
  }),
  getMessages: vi.fn(async (id: string) =>
    rows.filter((r) => r.conversation_id === id).map((r) => ({ ...r })),
  ),
  createMessage: vi.fn(async (data: Partial<AiMessageRow>) => {
    rows.push({ tool_calls: null, tool_call_id: null, ...data } as AiMessageRow);
  }),
}));

const { useAiChatStore } = await import("@/stores/aiChatStore");
const aiQueries = await import("@/db/queries/ai");
const { executeTool } = await import("@/lib/aiTools");
const store = () => useAiChatStore.getState();
const chatOf = (id: string) => store().chats[id];

const call = (callId: string, args = "{}") => ({
  id: callId,
  type: "function",
  function: { name: "delete_task", arguments: args },
});
/** The next stream, once the model is asked again. */
async function nextStream(count: number) {
  await vi.waitFor(() => expect(streams.length).toBe(count));
  return streams[count - 1];
}
const DELETE = { title: 'Delete "A"?', confirmLabel: "Delete task" };
const READ = { ...DELETE, remember: { key: "server:1:read", label: "Allow reading" } };

/** Make the next tool ask first, like a real one. Returns what it got when it ran. */
function toolThatAsks(approval: object) {
  const ran: Record<string, string>[] = [];
  vi.mocked(executeTool).mockImplementationOnce(async (_name, _json, host: ToolHost) => {
    const inputs = await host.approve(approval as Parameters<ToolHost["approve"]>[0]);
    if (!inputs) return { status: "rejected", content: '{"error":"refused"}' };
    ran.push(inputs);
    return { status: "done", content: '{"ok":true}' };
  });
  return ran;
}
const waiting = (id: string) =>
  vi.waitFor(() => {
    const pending = chatOf(id).run?.approval;
    expect(pending).toBeTruthy();
    return pending!;
  });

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
  vault.has_master_password = 0;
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
      return { status: "done", content: "{}" };
    });
    stream.resolve({ content: null, tool_calls: [call("1"), call("2")] });
    await sent;
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(chatOf(id).messages[1].activities?.map((a) => a.status)).toEqual(["done", "stopped"]);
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

describe("approvals", () => {
  it("runs the tool only after the user agrees, and keeps what they typed out of the chat", async () => {
    const ran = toolThatAsks({ ...DELETE, inputs: [{ key: "password", label: "Password", secret: true }] });
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1")] });
    const { callId } = await waiting(id);
    const [activity] = chatOf(id).messages[1].activities!;
    expect(activity).toMatchObject({ callId, status: "waiting" });
    expect(ran).toEqual([]);

    store().answerApproval(id, { inputs: { password: "hunter2" }, remember: false });
    (await nextStream(2)).resolve({ content: "done" });
    await sent;
    expect(ran).toEqual([{ password: "hunter2" }]);
    expect(chatOf(id).messages[1].activities![0].status).toBe("done");
    expect(JSON.stringify([rows, streams[1].messages, store().chats])).not.toContain("hunter2");
  });

  it("tells the model about a refusal and goes on", async () => {
    const ran = toolThatAsks(DELETE);
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1")] });
    await waiting(id);
    store().answerApproval(id, null);
    const next = await nextStream(2);
    expect(next.messages[next.messages.length - 1]).toMatchObject({ role: "tool", content: '{"error":"refused"}' });
    next.resolve({ content: "ok" });
    await sent;
    expect(ran).toEqual([]);
    expect(chatOf(id).messages[1].activities![0].status).toBe("rejected");
  });

  it("remembers a permission for this chat only", async () => {
    const ran = toolThatAsks(READ);
    toolThatAsks(READ);
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1"), call("2")] });
    await waiting(id);
    store().answerApproval(id, { inputs: {}, remember: true });
    (await nextStream(2)).resolve({ content: "ok" });
    await sent;
    expect(ran).toHaveLength(1);
    expect(chatOf(id).messages[1].activities!.map((a) => a.status)).toEqual(["done", "done"]);

    toolThatAsks(READ);
    const other = await ask("other");
    other.stream.resolve({ content: null, tool_calls: [call("1")] });
    await waiting(other.id);
    store().stop(other.id);
    await other.sent;
  });

  it.each([
    ["destructive", { ...READ, destructive: true }],
    ["asking for input", { ...READ, inputs: [{ key: "k", label: "K" }] }],
  ])("asks every time for something %s", async (_, approval) => {
    toolThatAsks(approval);
    toolThatAsks(approval);
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1"), call("2")] });
    const first = await waiting(id);
    store().answerApproval(id, { inputs: {}, remember: true });
    await vi.waitFor(() => expect(chatOf(id).run?.approval?.callId).not.toBe(first.callId));
    await waiting(id);
    store().stop(id);
    await sent;
  });

  it.each(["stop", "deleteChat"] as const)("does not run the tool after %s", async (action) => {
    const ran = toolThatAsks(DELETE);
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1")] });
    await waiting(id);
    const ended = store()[action](id);
    store().answerApproval(id, { inputs: {}, remember: false });
    await sent;
    await ended;
    expect(ran).toEqual([]);
    expect(streams).toHaveLength(1);
    if (action === "stop") {
      expect(chatOf(id).run).toBeNull();
      expect(chatOf(id).messages[1].activities![0].status).toBe("stopped");
    }
  });
});

describe("undo", () => {
  async function change(undo: () => Promise<void>) {
    const change = { summary: 'Created task "A"' };
    vi.mocked(executeTool).mockResolvedValueOnce({ status: "done", content: "{}", change, undo });
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [call("1")] });
    (await nextStream(2)).resolve({ content: "ok" });
    await sent;
    return { id, activity: () => chatOf(id).messages[1].activities![0] };
  }

  it("undoes once, and tells the model", async () => {
    const undo = vi.fn(async () => {});
    const { id, activity } = await change(undo);
    expect(activity()).toMatchObject({ canUndo: true, change: { summary: 'Created task "A"' } });
    const { callId } = activity();
    await Promise.all([store().undoChange(id, callId), store().undoChange(id, callId)]);
    await store().undoChange(id, callId);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(activity()).toMatchObject({ canUndo: false, undo: "undone" });

    await store().loadMessages(id);
    expect(activity()).toMatchObject({ undo: "undone", change: { summary: 'Created task "A"' } });
    store().setDraft(id, "next");
    const sent = store().send(id);
    const { messages, resolve } = await nextStream(3);
    // At the start, which stays when a long result is shortened
    expect(messages.find((m) => m.role === "tool")?.content).toMatch(/^\[.*undone this change/);
    resolve({ content: "ok" });
    await sent;
  });

  it("can be tried again after a failure, also after a refresh", async () => {
    const undo = vi.fn().mockRejectedValueOnce(new Error("changed since"));
    const { id, activity } = await change(undo);
    await expect(store().undoChange(id, activity().callId)).rejects.toThrow("changed since");
    await store().loadMessages(id);
    expect(activity().undo).toBeUndefined();
    expect(activity().canUndo).toBe(true);
    await store().undoChange(id, activity().callId);
    expect(activity().undo).toBe("undone");
  });
});

describe("cut replies", () => {
  it("keeps the text and continues after it", async () => {
    const { id, sent, stream } = await ask("write");
    stream.resolve({ content: "Part one", cut: true });
    await sent;
    expect(chatOf(id).messages[1]).toMatchObject({ content: "Part one", cut: "length" });
    expect(chatOf(id).notice?.retryLabel).toBe("Continue");

    const retried = store().retry(id);
    const next = await nextStream(2);
    expect(next.messages[next.messages.length - 1]).toMatchObject({ role: "user" });
    next.resolve({ content: "Part two" });
    await retried;
    expect(chatOf(id).messages.map((m) => m.content)).toEqual(["write", "Part one", "Part two"]);
    expect(rows).toHaveLength(3);
  });

  it("does not run a tool call from a cut reply", async () => {
    const { id, sent, stream } = await ask("write");
    stream.resolve({ content: null, cut: true, tool_calls: [call("1", '{"id":')] });
    await sent;
    expect(executeTool).not.toHaveBeenCalled();
    expect(chatOf(id).messages[1]).toMatchObject({ cut: "length", activities: [{ status: "failed" }] });
    expect(chatOf(id).notice?.retryLabel).toBe("Continue");
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant", "tool"]);
  });
});

it("does not keep the arguments of a call that was refused for a secret in them", async () => {
  vi.mocked(executeTool).mockResolvedValueOnce({ status: "failed", content: "{}", hasSecret: true });
  const { sent, stream } = await ask("go");
  stream.resolve({ content: null, tool_calls: [call("1", '{"notes":"hunter2"}'), call("2", '{"id":"x"}')] });
  (await nextStream(2)).resolve({ content: "ok" });
  await sent;
  expect(JSON.stringify(rows)).not.toContain("hunter2");
  expect(JSON.parse(rows[1].tool_calls!).map((c: ReturnType<typeof call>) => c.function.arguments)).toEqual([
    "{}",
    '{"id":"x"}',
  ]);
});

describe("what comes from a vault with a master password", () => {
  const vaultCall = (id: string, name: string, args: object) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });
  /** Every value that was ever written, also ones that were replaced later */
  const written = () =>
    JSON.stringify([
      rows,
      vi.mocked(aiQueries.createMessage).mock.calls,
      vi.mocked(aiQueries.updateMessage).mock.calls,
    ]);
  async function run(calls: ReturnType<typeof vaultCall>[], results: ToolResult[]) {
    for (const result of results) vi.mocked(executeTool).mockResolvedValueOnce(result);
    const { id, sent, stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: calls });
    const next = await nextStream(2);
    next.resolve({ content: "ok" });
    await sent;
    return { id, next };
  }

  it("reaches the model for this reply, and is never saved", async () => {
    vault.has_master_password = 1;
    const undo = vi.fn(async () => {});
    const change = { summary: 'Changed "NAME-1"', item: { kind: "credential" as const, id: "c", title: "NAME-1" } };
    const { id, next } = await run(
      [
        vaultCall("1", "list_credentials", { query: "NAME-1" }),
        vaultCall("2", "save_credential", { name: "NAME-1" }),
        vaultCall("3", "search_all", { query: "NAME-1" }),
        vaultCall("4", "get_credential", { id: "NAME-1" }),
      ],
      [
        { status: "done", content: '{"name":"NAME-1"}' },
        { status: "done", content: '{"name":"NAME-1"}', change, undo },
        { status: "done", content: '{"results":{"credential":{"items":[{"title":"NAME-1"}]}}}' },
        { status: "failed", content: '{"error":"NAME-1 is in the trash"}' },
      ],
    );
    expect(JSON.stringify(next.messages)).toContain("NAME-1");
    expect(written()).not.toContain("NAME-1");

    const activities = chatOf(id).messages[1].activities!;
    await store().undoChange(id, activities[1].callId);
    expect(undo).toHaveBeenCalled();
    expect(written()).not.toContain("NAME-1");
    await store().loadMessages(id);
    expect(chatOf(id).messages[1].activities).toMatchObject([
      { status: "done" },
      { status: "done", undo: "undone", change: { summary: "Used Credentials" } },
      { status: "done" },
      { status: "failed" },
    ]);
  });

  it("keeps a search that found nothing in the vault, with its words", async () => {
    vault.has_master_password = 1;
    const args = { query: "invoice" };
    await run(
      [vaultCall("1", "search_all", args), vaultCall("2", "list_tasks", args)],
      [
        { status: "done", content: '{"results":{"task":{"items":[{"title":"invoice"}]}}}' },
        { status: "done", content: '{"tasks":["invoice"]}' },
      ],
    );
    expect(JSON.parse(rows[1].tool_calls!).map((c: any) => c.function.arguments)).toEqual([
      JSON.stringify(args),
      JSON.stringify(args),
    ]);
    expect(rows[2].content).toContain("invoice");
  });

  it("leaves no arguments behind when the app closes while the tool runs", async () => {
    vault.has_master_password = 1;
    vi.mocked(executeTool).mockImplementationOnce(() => new Promise(() => {}));
    const { stream } = await ask("go");
    stream.resolve({ content: null, tool_calls: [vaultCall("1", "search_all", { query: "NAME-1" })] });
    await vi.waitFor(() => expect(executeTool).toHaveBeenCalled());
    expect(written()).not.toContain("NAME-1");
  });

  it("is saved as before without a master password", async () => {
    await run([vaultCall("1", "list_credentials", { query: "A" })], [{ status: "done", content: '{"total":1}' }]);
    expect(rows[2].content).toContain('{"total":1}');
    expect(rows[1].tool_calls).toContain("query");
  });
});

describe("asking again", () => {
  /** A chat with two answered questions, the second with a tool. */
  async function twoTurns() {
    const { id, sent, stream } = await ask("one");
    stream.resolve({ content: "answer one" });
    await sent;
    store().setDraft(id, "two");
    const second = store().send(id);
    (await nextStream(2)).resolve({ content: null, tool_calls: [call("1")] });
    (await nextStream(3)).resolve({ content: "answer two" });
    await second;
    return id;
  }
  const texts = (id: string) => chatOf(id).messages.map((m) => m.content);

  it("regenerates the last answer", async () => {
    const id = await twoTurns();
    const done = store().regenerate(id);
    (await nextStream(4)).resolve({ content: "better" });
    await done;
    expect(texts(id)).toEqual(["one", "answer one", "two", "better"]);
    expect(rows.map((r) => r.content)).toEqual(["one", "answer one", "two", "better"]);
  });

  it("edits a message and drops what came after", async () => {
    const id = await twoTurns();
    const done = store().editMessage(id, chatOf(id).messages[0].id, " uno ");
    const next = await nextStream(4);
    expect(next.messages).toHaveLength(2);
    expect(next.messages[1].content).toMatch(/uno$/);
    next.resolve({ content: "answer uno" });
    await done;
    expect(texts(id)).toEqual(["uno", "answer uno"]);
    expect(rows.map((r) => r.content)).toEqual(["uno", "answer uno"]);
  });

  it("changes nothing when that can't be saved", async () => {
    const id = await twoTurns();
    const saved = structuredClone(rows);
    const shown = chatOf(id).messages;
    vi.mocked(aiQueries.deleteMessages).mockRejectedValueOnce(new Error("disk full"));
    await expect(store().editMessage(id, shown[0].id, "uno")).rejects.toThrow("disk full");
    expect(rows).toEqual(saved);
    expect(chatOf(id)).toMatchObject({ messages: shown, run: null });
    expect(streams).toHaveLength(3);
  });

  it("deletes nothing when the message is gone", async () => {
    const id = await twoTurns();
    rows.splice(0, 1);
    await expect(store().editMessage(id, chatOf(id).messages[0].id, "uno")).rejects.toThrow();
    expect(aiQueries.deleteMessages).not.toHaveBeenCalled();
  });
});

describe("model per chat", () => {
  const open = async (model: string) => {
    const id = crypto.randomUUID();
    vi.mocked(aiQueries.getConversationById).mockResolvedValueOnce({ id, model } as AiConversationRow);
    store().selectChat(id);
    await vi.waitFor(() => expect(chatOf(id).load).toBe("ready"));
    store().setDraft(id, "hi");
    const count = streams.length;
    void store().send(id);
    const stream = await nextStream(count + 1);
    stream.resolve({ content: "ok" });
    return stream.model;
  };

  it("uses the saved model, or the default when it is not active", async () => {
    expect(await open("p:other")).toBe("p:other");
    expect(await open("other")).toBe("p:other"); // saved without a provider
    expect(await open("gone:model")).toBe("p:m");
    expect(await open("")).toBe("p:m");
  });

  it("keeps a pick to its own chat and saves it", async () => {
    store().newChat();
    const id = store().activeId;
    store().pickModel(id, "p:other");
    const a = await ask("a");
    expect(a.id).toBe(id);
    expect(a.stream.model).toBe("p:other");
    expect(aiQueries.createConversation).toHaveBeenCalledWith({ id, title: "a", model: "p:other" });
    const b = await ask("b");
    expect(b.stream.model).toBe("p:m");
    a.stream.resolve({ content: "ok" });
    b.stream.resolve({ content: "ok" });
    await Promise.all([a.sent, b.sent]);
  });
});

it("puts the old title back when a rename can't be saved", async () => {
  useAiChatStore.setState({ conversations: [{ id: "x", title: "Old" } as AiConversationRow] });
  vi.mocked(aiQueries.updateConversation).mockRejectedValueOnce(new Error("disk full"));
  await expect(store().renameChat("x", "New")).rejects.toThrow("disk full");
  expect(store().conversations![0].title).toBe("Old");
});
