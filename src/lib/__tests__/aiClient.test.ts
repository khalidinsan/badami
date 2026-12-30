import { describe, expect, it, vi } from "vitest";
import type { AiMessage } from "@/lib/aiClient";

type Request = { body: Record<string, any>; onEvent: (event: unknown) => void };
const { events, requests, provider } = vi.hoisted(() => ({
  events: [] as object[],
  requests: [] as Request[],
  provider: { protocol: "openai-chat", type: "openrouter" },
}));

vi.mock("@/lib/aiTransport", () => ({
  AiError: Error,
  requestAi: async (request: Request) => {
    requests.push(request);
    for (const event of events) request.onEvent(event);
  },
}));
vi.mock("@/lib/aiProviders", () => ({
  getAiConfig: () => ({}),
  findProvider: () => provider,
  modelProblem: () => null,
  getCachedModel: () => undefined,
  getConnection: () => ({ protocol: provider.protocol, baseUrl: "", headers: {} }),
  parseModelRef: () => ({ model: "m" }),
}));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ getSetting: () => "" }) },
}));

const { outputLimit, streamChat } = await import("@/lib/aiClient");

function run(protocol: string, sent: object[], messages: AiMessage[] = [{ role: "user", content: "hi" }]) {
  provider.protocol = protocol;
  events.splice(0, events.length, ...sent);
  return streamChat({ model: "p:m", messages });
}

const chat = (delta: object, finish_reason: string | null = null) => ({ choices: [{ delta, finish_reason }] });
const block = (index: number, content_block: object, delta: object) => [
  { type: "content_block_start", index, content_block },
  { type: "content_block_delta", index, delta },
];

describe("replies that hit the output limit", () => {
  it.each([
    [
      "openai-chat",
      [chat({ content: "Half" }), chat({}, "length")],
      [chat({ content: "Half" }), chat({}, "stop")],
    ],
    [
      "openai-responses",
      [{ type: "response.output_text.delta", delta: "Half" }, { type: "response.incomplete" }],
      [{ type: "response.output_text.delta", delta: "Half" }, { type: "response.completed" }],
    ],
    [
      "anthropic",
      [
        ...block(0, { type: "text", text: "" }, { type: "text_delta", text: "Half" }),
        { type: "message_delta", delta: { stop_reason: "max_tokens" } },
      ],
      [
        ...block(0, { type: "text", text: "" }, { type: "text_delta", text: "Half" }),
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
      ],
    ],
  ])("reads a cut text from %s", async (protocol, cut, whole) => {
    expect(await run(protocol, cut)).toMatchObject({ content: "Half", cut: true });
    expect(await run(protocol, whole)).toMatchObject({ content: "Half", cut: false });
  });

  it.each([
    [
      "openai-chat",
      [
        chat({ tool_calls: [{ index: 0, id: "1", function: { name: "t", arguments: '{"a":' } }] }),
        chat({}, "length"),
      ],
    ],
    [
      "openai-responses",
      [
        {
          type: "response.output_item.done",
          item: { type: "function_call", call_id: "1", name: "t", arguments: '{"a":' },
        },
        { type: "response.incomplete" },
      ],
    ],
    [
      "anthropic",
      [
        ...block(0, { type: "tool_use", id: "1", name: "t", input: {} }, { type: "input_json_delta", partial_json: '{"a":' }),
        { type: "message_delta", delta: { stop_reason: "max_tokens" } },
      ],
    ],
  ])("marks a cut tool call from %s", async (protocol, sent) => {
    expect(await run(protocol, sent)).toMatchObject({
      cut: true,
      tool_calls: [{ id: "1", function: { name: "t", arguments: '{"a":' } }],
    });
  });

  it.each(["openai-chat", "openai-responses"])("sends a saved cut call to %s as valid JSON", async (protocol) => {
    const call = { id: "1", type: "function" as const, function: { name: "t", arguments: '{"a":' } };
    await run(protocol, [{}], [
      { role: "assistant", content: null, tool_calls: [call] },
      { role: "tool", content: "Not run", tool_call_id: "1" },
    ]);
    const { body } = requests[requests.length - 1];
    const sent = body.messages?.[0].tool_calls[0].function ?? body.input[0];
    expect(sent.arguments).toBe("{}");
  });
});

it("gives a call without an id one of its own", async () => {
  const reply = await run("openai-chat", [
    chat({ tool_calls: [0, 1].map((index) => ({ index, function: { name: "t", arguments: "{}" } })) }),
  ]);
  const [a, b] = reply.tool_calls!;
  expect(a.id).toBeTruthy();
  expect(a.id).not.toBe(b.id);
});

it("limits a reply by what the model can do", () => {
  const model = { id: "m", name: "m" };
  expect(outputLimit(undefined)).toBe(8192);
  expect(outputLimit({ ...model, maxOutput: 128_000, contextLength: 200_000 })).toBe(16_000);
  expect(outputLimit({ ...model, maxOutput: 4096 })).toBe(4096);
  expect(outputLimit({ ...model, maxOutput: 32_000, contextLength: 32_000 })).toBe(8000);
});
