import { describe, expect, it } from "vitest";
import { CUT_MARKS, toApiMessages, toChatMessages } from "@/lib/aiChat";
import type { AiMessageRow } from "@/types/db";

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
