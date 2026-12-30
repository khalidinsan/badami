import { describe, expect, it, vi } from "vitest";
import type { AiMessage } from "@/lib/aiClient";
import type { AiMessageRow } from "@/types/db";

vi.mock("@/lib/aiTools", () => ({ busyLabel: (name: string) => name }));

const { CUT_MARKS, fitHistory, toApiMessages, toChatMessages, toolRowContent } = await import(
  "@/lib/aiChat"
);

let nextId = 0;
const row = (role: string, content: string, extra: Partial<AiMessageRow> = {}): AiMessageRow => ({
  id: String(nextId++),
  conversation_id: "c",
  role,
  content,
  tool_calls: null,
  tool_call_id: null,
  tokens_used: null,
  created_at: "2026-01-01T00:00:00.000Z",
  ...extra,
});
const callsOf = (...ids: string[]) => ({
  tool_calls: JSON.stringify(
    ids.map((id) => ({ id, type: "function", function: { name: "list_tasks", arguments: "{}" } })),
  ),
});

describe("toApiMessages", () => {
  it("answers every tool call, also those a stop left without a result", () => {
    const messages = toApiMessages([
      row("user", "hi"),
      row("assistant", "", callsOf("a", "b")),
      row("tool", "result a", { tool_call_id: "a" }),
      row("user", "again"),
      row("assistant", "", callsOf("a")),
      row("tool", "second a", { tool_call_id: "a" }),
    ]);
    expect(messages.map((m) => [m.role, m.tool_call_id])).toEqual([
      ["user", undefined],
      ["assistant", undefined],
      ["tool", "a"],
      ["tool", "b"],
      ["user", undefined],
      ["assistant", undefined],
      ["tool", "a"],
    ]);
    expect(messages[2].content).toBe("result a");
    expect(messages[6].content).toBe("second a");
  });
});

describe("toChatMessages", () => {
  it("reads back how a reply ended and hides empty rows", () => {
    const { messages, unfinished } = toChatMessages([
      row("user", "hi"),
      row("assistant", ""),
      row("assistant", `Half${CUT_MARKS.stopped}`),
    ]);
    expect(messages).toMatchObject([{ content: "hi" }, { content: "Half", cut: "stopped" }]);
    expect(unfinished).toBe(false);
  });

  it("is unfinished without an answer to the last question", () => {
    expect(toChatMessages([row("user", "hi")]).unfinished).toBe(true);
    expect(toChatMessages([row("user", "hi"), row("assistant", "", callsOf("a"))]).unfinished).toBe(true);
    expect(
      toChatMessages([row("user", "hi"), row("assistant", `x${CUT_MARKS.interrupted}`)]).unfinished,
    ).toBe(true);
    expect(toChatMessages([row("user", "hi"), row("assistant", "done")]).unfinished).toBe(false);
  });
});

describe("saved tool results", () => {
  const change = { summary: 'Created task "A"' };
  const rows = [
    row("user", "hi"),
    row("assistant", "", callsOf("a", "b", "c", "d")),
    row("tool", toolRowContent('{"id":1}', { status: "done", change }), { tool_call_id: "a" }),
    row("tool", '{"error":"Task not found"}', { tool_call_id: "b" }), // from an older version
    row("tool", '[{"id":1}]', { tool_call_id: "c" }), // from an older version
  ];

  it("shows the outcome of each call", () => {
    const { activities } = toChatMessages(rows).messages[1];
    expect(activities).toMatchObject([
      { status: "done", change },
      { status: "failed", error: "Task not found" },
      { status: "done" },
      { status: "stopped" },
    ]);
    expect(new Set(activities!.map((a) => a.callId)).size).toBe(4);
    expect(activities!.some((a) => a.canUndo)).toBe(false);
  });

  it("gives the model the plain result", () => {
    const results = toApiMessages(rows).filter((m) => m.role === "tool");
    expect(results.slice(0, 3).map((m) => m.content)).toEqual([
      '{"id":1}',
      '{"error":"Task not found"}',
      '[{"id":1}]',
    ]);
  });
});

it("shows what tools of older versions changed", () => {
  const old = (name: string, args: object, result: object) => [
    row("assistant", "", {
      tool_calls: JSON.stringify([{ id: "a", function: { name, arguments: JSON.stringify(args) } }]),
    }),
    row("tool", JSON.stringify(result), { tool_call_id: "a" }),
  ];
  const { messages } = toChatMessages([
    row("user", "hi"),
    ...old("create_task", { title: "A" }, { success: true, task_id: "1", title: "A" }),
    ...old("update_task", { task_id: "1", status: "done" }, { success: true, task_id: "1" }),
    ...old("update_task", { task_id: "2" }, { error: "Task not found" }),
    ...old("list_tasks", {}, []),
  ]);
  expect(messages.slice(1).map((m) => m.activities![0].change?.summary)).toEqual([
    'Created task "A"',
    "Updated a task",
    undefined,
    undefined,
  ]);
});

describe("fitHistory", () => {
  const user = (content: string): AiMessage => ({ role: "user", content });
  const toolTurn = (id: string, size: number): AiMessage[] => [
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name: "t", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: id, content: id.padEnd(size, ".") },
  ];
  const size = (messages: AiMessage[]) =>
    messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
  const expectPairs = (messages: AiMessage[]) => {
    const calls = messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id));
    expect(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id)).toEqual(calls);
  };

  it("leaves a chat that fits alone", () => {
    const messages = [user("a"), ...toolTurn("1", 900), user("b")];
    expect(fitHistory(messages, 1000)).toEqual(messages);
  });

  it("shortens old results before it drops anything", () => {
    const messages = [user("a"), ...toolTurn("1", 5000), ...toolTurn("2", 3000)];
    const fitted = fitHistory(messages, 6000);
    expect(fitted).toHaveLength(5);
    expect(fitted[2].content!.length).toBeLessThan(700);
    expect(fitted[4]).toEqual(messages[4]);
  });

  it("drops whole turns, keeps results with their calls, and says so", () => {
    const messages = Array.from({ length: 30 }, (_, i) => [
      user(`question ${i}`),
      ...toolTurn(String(i), 400),
      { role: "assistant", content: "answer" },
    ]).flat();
    messages.push(user("latest"));
    const fitted = fitHistory(messages, 5000);
    expect(size(fitted)).toBeLessThan(5000);
    expect(fitted[0]).toMatchObject({ role: "user", content: expect.stringMatching(/left out.*\nquestion/) });
    expect(fitted[fitted.length - 1].content).toBe("latest");
    expectPairs(fitted);
  });

  it("drops the first steps of a single long turn, and says what they did", () => {
    const messages = [user("make pages")];
    const starts = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const [call, result] = toolTurn(String(i), 100);
      call.tool_calls![0].function.arguments = JSON.stringify({ text: "x".repeat(900) });
      messages.push(call, result);
      const fitted = fitHistory(messages, 8000);
      const length = fitted.reduce(
        (sum, m) => sum + (m.tool_calls?.[0].function.arguments.length ?? 0),
        size(fitted),
      );
      expect(length).toBeLessThan(8400);
      expect(fitted[0]).toMatchObject({ role: "user", content: expect.stringMatching(/make pages$/) });
      expect(fitted.slice(-2)).toEqual([call, result]);
      expectPairs(fitted);
      starts.add(fitted[0].content!);
    }
    expect([...starts].pop()).toMatch(/already called: t \(\d+x\)/);
    expect(starts.size).toBeLessThan(12);

    // The next question drops the turn whole when it needs the space.
    messages.push({ role: "assistant", content: "x".repeat(7900) }, user("next"));
    const next = fitHistory(messages, 8000);
    expect(next).toHaveLength(1);
    expect(next[0].content).toMatch(/left out[^]*next$/);
    expect(next[0].content).not.toContain("already called");
  });

  it("does not move the cut with every message", () => {
    const messages: AiMessage[] = [];
    const starts: string[] = [];
    for (let i = 0; i < 60; i++) {
      messages.push(user(`question ${i} `.padEnd(200, ".")));
      starts.push(fitHistory(messages, 5000)[0].content!);
      messages.push({ role: "assistant", content: "answer".padEnd(200, ".") });
    }
    // 24,000 characters, and every cut makes room for 2,500
    expect(new Set(starts).size).toBeLessThan(11);
  });

  it("keeps the latest question, and limits results that are too much on their own", () => {
    const messages = [
      user("old"),
      { role: "assistant", content: "x".repeat(3000) },
      user("latest"),
      ...toolTurn("1", 30_000),
    ];
    const fitted = fitHistory(messages, 4000);
    expect(fitted[0].content).toMatch(/latest$/);
    expect(size(fitted)).toBeLessThan(4200);
    expectPairs(fitted);
  });
});
