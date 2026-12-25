import { beforeEach, expect, it, vi } from "vitest";
import type { AiMessage, AiReply } from "@/lib/aiClient";
import type { IdeAgentHost } from "@/lib/ideAgentTools";

const { streamChat } = vi.hoisted(() => ({ streamChat: vi.fn() }));
vi.mock("@/lib/aiClient", () => ({ streamChat }));
vi.mock("@/lib/aiProviders", () => ({
  getAiConfig: () => ({ providers: [], activeModels: ["p:m"], defaultModel: "p:m" }),
  modelProblem: () => null,
  getCachedModel: () => undefined,
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("sonner", () => ({ toast: {} }));

const { createIdeAgentStore, trimHistory } = await import("../ideAgentStore");

const call = (name: string, args: object, id = name) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});
const reply = (content: string | null, ...tool_calls: ReturnType<typeof call>[]): AiReply => ({
  content,
  tool_calls: tool_calls.length ? tool_calls : undefined,
});

let files: Record<string, string>;
let host: IdeAgentHost;
/** Messages of each request, copied when it was sent */
let requests: AiMessage[][];
let replies: AiReply[];

beforeEach(() => {
  files = { "/w/a": "old" };
  requests = [];
  replies = [];
  streamChat.mockReset().mockImplementation(async ({ messages }) => {
    requests.push(structuredClone(messages));
    return replies.shift() ?? reply("ok");
  });
  host = {
    serverName: () => "server",
    workingDir: () => "/w",
    activeFile: () => null,
    readText: async (path) => {
      if (!(path in files)) throw "No such file";
      return files[path];
    },
    listDir: async () => [],
    query: vi.fn(),
    runCommand: vi.fn(async () => ({ stdout: "out", stderr: "", exit_code: 0, truncated: false })),
    createFile: vi.fn(async () => {}),
    applyEdit: vi.fn(async () => true),
  };
});

function start(...script: AiReply[]) {
  replies = script;
  const store = createIdeAgentStore(host);
  const send = (text: string) => {
    store.getState().setInput(text);
    store.getState().send();
  };
  send("go");
  const card = () => store.getState().messages.find((m) => m.approval || m.edit)!;
  const idle = () => vi.waitFor(() => expect(store.getState().running).toBe(false));
  const asked = () => vi.waitFor(() => expect(card()?.approval?.status).toBe("pending"));
  return { store, send, card, idle, asked };
}
const toolResults = (messages: AiMessage[]) =>
  messages.filter((m) => m.role === "tool").map((m) => m.content);

it("runs a command only after approval", async () => {
  const { store, card, asked, idle } = start(reply(null, call("run_command", { command: "ls" })));
  await asked();
  expect(host.runCommand).not.toHaveBeenCalled();
  expect(card().approval).toMatchObject({ text: "ls", target: "/w" });
  store.getState().answerApproval(card().id, true);
  await idle();
  expect(host.runCommand).toHaveBeenCalledWith("ls", "/w");
  expect(toolResults(requests[1])).toEqual(["out"]);
});

it("does nothing when a command is rejected, and tells the model", async () => {
  const { store, card, asked, idle } = start(reply(null, call("run_command", { command: "ls" })));
  await asked();
  store.getState().answerApproval(card().id, false);
  await idle();
  expect(host.runCommand).not.toHaveBeenCalled();
  expect(toolResults(requests[1])[0]).toMatch(/rejected/);
});

it("stops during a command without running the next one, and can continue", async () => {
  host.runCommand = vi.fn(() => new Promise<never>(() => {}));
  const { store, send, card, idle } = start(
    reply(null, call("run_command", { command: "one" }, "1"), call("run_command", { command: "two" }, "2")),
  );
  store.getState().setAllowCommands(true);
  await vi.waitFor(() => expect(card()?.approval?.status).toBe("running"));
  store.getState().stop();
  await idle();
  expect(host.runCommand).toHaveBeenCalledTimes(1);
  expect(card().approval?.status).toBe("stopped");

  send("next");
  await idle();
  expect(requests).toHaveLength(2);
  expect(toolResults(requests[1])).toHaveLength(2);
});

it("turns creating an existing file into an edit", async () => {
  const { card, idle } = start(reply(null, call("create_file", { path: "a", content: "new" })));
  await idle();
  expect(host.createFile).not.toHaveBeenCalled();
  expect(card().edit).toMatchObject({ path: "/w/a", base: "old", content: "new", status: "pending" });
});

it("goes on after a tool fails", async () => {
  const { idle } = start(reply(null, call("read_file", { path: "/missing" })));
  await idle();
  expect(toolResults(requests[1])[0]).toMatch(/Failed/);
});

it("tells the model when a changed file kept an edit from being applied", async () => {
  host.applyEdit = vi.fn(async () => false);
  const { store, send, card, idle } = start(
    reply(null, call("read_file", { path: "/w/a" })),
    reply(null, call("edit_file", { path: "/w/a", new_content: "new" })),
  );
  await idle();
  await store.getState().applyEdit(card().id);
  expect(card().edit?.status).toBe("outdated");
  send("next");
  await idle();
  expect(toolResults(requests[requests.length - 1])[1]).toMatch(/Not applied/);
});

it("trims whole turns, so no tool result loses its call", () => {
  const long = "x".repeat(1000);
  const turn = (id: string): AiMessage[] => [
    { role: "user", content: id },
    { role: "assistant", content: null, tool_calls: [call("read_file", {}, id)] },
    { role: "tool", content: long, tool_call_id: id },
  ];
  const kept = trimHistory([...turn("1"), ...turn("2")], 1500);
  expect(kept.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  expect(kept[0].content).toBe("2");
});
