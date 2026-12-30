import { v4 as uuidv4 } from "uuid";
import {
  findProvider,
  getAiConfig,
  getCachedModel,
  getConnection,
  modelProblem,
  parseModelRef,
  type AiModel,
} from "@/lib/aiProviders";
import { AiError, requestAi } from "@/lib/aiTransport";
import { useSettingsStore } from "@/stores/settingsStore";

export interface AiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AiTool {
  type: "function";
  function: { name: string; description: string; parameters: object };
}

/** Conversation in OpenAI's chat format, converted per provider when sent. */
export interface AiMessage {
  role: string;
  content: string | null;
  tool_calls?: AiToolCall[];
  tool_call_id?: string;
  /**
   * The reply exactly as the provider sent it, reasoning included. Providers
   * need it back while a tool loop is running, but not in later turns.
   */
  raw?: unknown[];
}

export interface AiReply {
  content: string | null;
  tool_calls?: AiToolCall[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  raw?: unknown[];
  /** The model hit its output limit. The last tool call can be incomplete, so don't run any. */
  cut?: boolean;
}

interface ChatOptions {
  /** `providerId:model` */
  model: string;
  messages: AiMessage[];
  tools?: AiTool[];
  signal?: AbortSignal;
  onText?: (text: string) => void;
  /** Only sent to OpenRouter: elsewhere newer models reject these. */
  temperature?: number;
  maxTokens?: number;
}

/** Tokens to allow for one reply. Large enough for long documents, with room left for the chat. */
export function outputLimit(model: AiModel | undefined): number {
  const { maxOutput = 8192, contextLength = Infinity } = model ?? {};
  return Math.floor(Math.min(16_000, maxOutput, contextLength / 4));
}

/** Send a conversation to whichever provider hosts the model and stream the reply. */
export async function streamChat(options: ChatOptions): Promise<AiReply> {
  const config = getAiConfig(useSettingsStore.getState().getSetting);
  const provider = findProvider(config, options.model);
  const problem = modelProblem(config, options.model);
  if (!provider || problem) {
    throw new AiError(`${problem}. Go to Settings → AI assistant.`, { code: "config" });
  }

  const { model } = parseModelRef(options.model);
  const { protocol, baseUrl, headers } = getConnection(provider);
  const { path, body, read } = {
    "openai-chat": openAiChat,
    "openai-responses": openAiResponses,
    anthropic: anthropicMessages,
  }[protocol](options, provider.type === "openrouter");

  let events = 0;
  await requestAi({
    url: `${baseUrl}${path}`,
    headers,
    body: { model, stream: true, ...body },
    signal: options.signal,
    onEvent: (event) => {
      events++;
      if (event.error || event.type === "error") {
        throw AiError.from(event.error ?? event, JSON.stringify(event));
      }
      read.event(event);
    },
  });
  if (events === 0) {
    throw new Error(`${baseUrl}${path} sent no reply. Check the base URL and compatibility.`);
  }
  return read.reply();
}

interface Protocol {
  path: string;
  body: Record<string, unknown>;
  read: { event: (event: any) => void; reply: () => AiReply };
}

function usageOf(prompt = 0, completion = 0) {
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

// ─── OpenAI Chat Completions (OpenRouter and compatible servers) ────

function openAiChat(options: ChatOptions, isOpenRouter: boolean): Protocol {
  let content = "";
  let usage: AiReply["usage"];
  let cut = false;
  const toolCalls: AiToolCall[] = [];

  return {
    path: "/chat/completions",
    body: {
      messages: options.messages.map(({ role, content, tool_calls, tool_call_id }) => ({
        role,
        content,
        tool_calls: tool_calls?.map((call) => ({
          ...call,
          function: { ...call.function, arguments: validJson(call.function.arguments) },
        })),
        tool_call_id,
      })),
      ...(options.tools ? { tools: options.tools, tool_choice: "auto" } : {}),
      ...(isOpenRouter ? { temperature: options.temperature, max_tokens: options.maxTokens } : {}),
    },
    read: {
      event: (event) => {
        // Usage can come in a last event that has no choices.
        if (event.usage) {
          usage = usageOf(event.usage.prompt_tokens, event.usage.completion_tokens);
        }
        const choice = event.choices?.[0];
        if (choice?.finish_reason === "length") cut = true;
        const delta = choice?.delta;
        if (delta?.content) {
          content += delta.content;
          options.onText?.(delta.content);
        }
        for (const part of delta?.tool_calls ?? []) {
          const call = (toolCalls[part.index ?? 0] ??= {
            id: "",
            type: "function",
            function: { name: "", arguments: "" },
          });
          if (part.id) call.id = part.id;
          call.function.name += part.function?.name ?? "";
          call.function.arguments += part.function?.arguments ?? "";
        }
      },
      reply: () => ({
        content: content || null,
        // Results are matched by id, and some servers leave it out.
        tool_calls:
          toolCalls.length > 0
            ? toolCalls.filter(Boolean).map((call) => ({ ...call, id: call.id || uuidv4() }))
            : undefined,
        usage,
        cut,
      }),
    },
  };
}

// ─── OpenAI Responses ───────────────────────────────────────────────
// OpenAI's own models need this API: from GPT-5.4 on, Chat Completions does
// not allow tools together with reasoning.

function openAiResponses(options: ChatOptions): Protocol {
  const { system, turns } = splitSystem(options.messages);
  let content = "";
  let usage: AiReply["usage"];
  let cut = false;
  const output: any[] = [];

  return {
    path: "/responses",
    body: {
      instructions: system || undefined,
      input: turns.flatMap((m): unknown[] => {
        if (m.raw) return m.raw;
        if (m.role === "tool") {
          return [{ type: "function_call_output", call_id: m.tool_call_id, output: m.content ?? "" }];
        }
        return [
          ...(m.content ? [{ role: m.role, content: m.content }] : []),
          ...(m.tool_calls ?? []).map((call) => ({
            type: "function_call",
            call_id: call.id,
            name: call.function.name,
            arguments: validJson(call.function.arguments),
          })),
        ];
      }),
      tools: options.tools?.map(({ function: fn }) => ({ type: "function", ...fn, strict: false })),
      store: false,
    },
    read: {
      event: (event) => {
        switch (event.type) {
          case "response.output_text.delta":
            content += event.delta;
            options.onText?.(event.delta);
            break;
          case "response.output_item.done":
            output.push(event.item);
            break;
          case "response.failed":
            throw AiError.from(event.response?.error, "The model failed to reply");
          case "response.completed":
          case "response.incomplete": {
            cut = event.type === "response.incomplete";
            const tokens = event.response?.usage;
            if (tokens) usage = usageOf(tokens.input_tokens, tokens.output_tokens);
          }
        }
      },
      reply: () => {
        const calls = output
          .filter((item) => item.type === "function_call")
          .map((item): AiToolCall => ({
            id: item.call_id,
            type: "function",
            function: { name: item.name, arguments: item.arguments },
          }));
        return {
          content: content || null,
          tool_calls: calls.length > 0 ? calls : undefined,
          usage,
          raw: output,
          cut,
        };
      },
    },
  };
}

// ─── Anthropic Messages ─────────────────────────────────────────────

function anthropicMessages(options: ChatOptions): Protocol {
  const { system, turns } = splitSystem(options.messages);
  let content = "";
  let stopReason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  const blocks: any[] = [];
  const toolArguments: Record<number, string> = {};

  return {
    path: "/messages",
    body: {
      system: system || undefined,
      messages: toAnthropicMessages(turns),
      tools: options.tools?.map(({ function: { parameters, ...fn } }) => ({
        ...fn,
        input_schema: parameters,
      })),
      // Required here, and it has to leave room for thinking.
      max_tokens: outputLimit(getCachedModel(options.model)),
    },
    read: {
      event: (event) => {
        switch (event.type) {
          case "message_start":
            inputTokens = event.message?.usage?.input_tokens ?? 0;
            break;
          case "content_block_start":
            blocks[event.index] = { ...event.content_block };
            break;
          case "content_block_delta": {
            const block = blocks[event.index];
            const delta = event.delta;
            if (delta.type === "text_delta") {
              block.text += delta.text;
              content += delta.text;
              options.onText?.(delta.text);
            } else if (delta.type === "input_json_delta") {
              toolArguments[event.index] = (toolArguments[event.index] ?? "") + delta.partial_json;
            } else if (delta.type === "thinking_delta") {
              block.thinking += delta.thinking;
            } else if (delta.type === "signature_delta") {
              block.signature = delta.signature;
            }
            break;
          }
          case "message_delta":
            stopReason = event.delta?.stop_reason ?? stopReason;
            outputTokens = event.usage?.output_tokens ?? outputTokens;
        }
      },
      reply: () => {
        if (stopReason === "refusal") throw new Error("The model declined to answer this request");
        const calls: AiToolCall[] = [];
        blocks.forEach((block, index) => {
          if (block.type !== "tool_use") return;
          const args = toolArguments[index] || JSON.stringify(block.input ?? {});
          block.input = parseObject(args);
          calls.push({
            id: block.id,
            type: "function",
            function: { name: block.name, arguments: args },
          });
        });
        return {
          content: content || null,
          tool_calls: calls.length > 0 ? calls : undefined,
          usage: usageOf(inputTokens, outputTokens),
          raw: blocks.filter((b) => b && !(b.type === "text" && !b.text)),
          cut: stopReason === "max_tokens" || stopReason === "model_context_window_exceeded",
        };
      },
    },
  };
}

function toAnthropicMessages(turns: AiMessage[]) {
  const messages: { role: string; content: unknown[] }[] = [];
  // Other providers use characters Anthropic does not accept in tool ids.
  const toolId = (id = "") => id.replace(/[^a-zA-Z0-9_-]/g, "_");

  for (const m of turns) {
    const text = m.content?.trim() ? [{ type: "text", text: m.content }] : [];
    let role = m.role;
    let content: unknown[];
    if (m.raw) {
      content = m.raw;
    } else if (m.role === "tool") {
      role = "user";
      content = [
        { type: "tool_result", tool_use_id: toolId(m.tool_call_id), content: m.content ?? "" },
      ];
    } else {
      content = [
        ...text,
        ...(m.tool_calls ?? []).map((call) => ({
          type: "tool_use",
          id: toolId(call.id),
          name: call.function.name,
          input: parseObject(call.function.arguments),
        })),
      ];
    }
    if (content.length === 0) continue;

    // All results of one turn have to be in a single message.
    const last = messages[messages.length - 1];
    if (last?.role === role) last.content.push(...content);
    else messages.push({ role, content: [...content] });
  }
  // The first message must come from the user.
  if (messages[0]?.role === "assistant") {
    messages.unshift({ role: "user", content: [{ type: "text", text: "(continued)" }] });
  }
  return messages;
}

function splitSystem(messages: AiMessage[]) {
  return {
    system: messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n"),
    turns: messages.filter((m) => m.role !== "system"),
  };
}

/** Providers reject a saved call whose arguments are not JSON, which a cut-off reply leaves. */
function validJson(json: string): string {
  try {
    JSON.parse(json);
    return json;
  } catch {
    return "{}";
  }
}

function parseObject(json: string): object {
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}
