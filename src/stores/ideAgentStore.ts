import { createStore } from "zustand/vanilla";
import { streamChat, type AiMessage, type AiReply } from "@/lib/aiClient";
import { getAiConfig, getCachedModel, modelProblem } from "@/lib/aiProviders";
import { errorText } from "@/lib/errors";
import {
  describeEntries,
  executeIdeTool,
  IDE_AGENT_TOOLS,
  toolFailure,
  toolPath,
  untilStopped,
  type ApprovalRequest,
  type EditProposal,
  type IdeAgentHost,
  type ToolRun,
} from "@/lib/ideAgentTools";
import { serverErrorText } from "@/lib/serverErrors";
import { useSettingsStore } from "@/stores/settingsStore";

export interface AgentApproval extends ApprovalRequest {
  status: "pending" | "running" | "done" | "failed" | "rejected" | "stopped";
  output?: string;
}

export interface AgentEdit extends EditProposal {
  status: "pending" | "applying" | "applied" | "dismissed" | "outdated";
  error?: string;
}

/** One entry in the chat. What the model sees is kept apart, in `history`. */
export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  /** The user stopped the agent here */
  stopped?: boolean;
  /** The reply failed. It can be tried again. */
  error?: string;
  /** The agent used all its steps. It can go on. */
  paused?: boolean;
  tools?: { name: string; path?: string }[];
  approval?: AgentApproval;
  edit?: AgentEdit;
  model?: string;
  tokens?: number;
  cost?: number;
}

export interface AgentAttachment {
  path: string;
  name: string;
}

export interface IdeAgentState {
  messages: AgentMessage[];
  input: string;
  attachments: AgentAttachment[];
  /** Overrides the default model from Settings */
  pickedModel: string | null;
  tokens: number;
  cost: number;
  running: boolean;
  /** Stop was pressed and the last step is still finishing */
  stopping: boolean;
  /** Commands run without asking, until the session closes or the user turns it off */
  allowCommands: boolean;

  setInput: (input: string) => void;
  attach: (file: AgentAttachment) => void;
  detach: (path: string) => void;
  pickModel: (model: string) => void;
  /** Send the text in the input */
  send: () => void;
  /** Try a failed reply again, or go on after a pause */
  resume: () => void;
  stop: () => void;
  answerApproval: (id: string, approved: boolean) => void;
  setAllowCommands: (allowCommands: boolean) => void;
  applyEdit: (id: string) => Promise<void>;
  dismissEdit: (id: string) => void;
  newChat: () => Promise<void>;
}

const MAX_STEPS = 30;
const NOT_RUN = "Not run: the user stopped the agent first.";
/** Results shorter than this are never blanked. Edit outcomes, which change later, are among them. */
const SMALL_RESULT = 500;
const REMOVED = "[Removed to save space. Run the tool again if you need this.]";

/** The model to use: the picked one while it is active, otherwise the default. */
export function agentModel(pickedModel: string | null) {
  const config = getAiConfig(useSettingsStore.getState().getSetting);
  const model =
    pickedModel && config.activeModels.includes(pickedModel) ? pickedModel : config.defaultModel;
  return { config, model, problem: modelProblem(config, model) };
}

/**
 * Make a conversation fit in `maxChars`. Whole turns go first, oldest first. If
 * the current turn alone is too long, its older tool results are blanked. Every
 * tool call keeps its result, which providers insist on.
 */
export function trimHistory(messages: AiMessage[], maxChars: number): AiMessage[] {
  const size = (m: AiMessage) =>
    (m.content?.length ?? 0) +
    (m.tool_calls ?? []).reduce((sum, call) => sum + call.function.arguments.length, 0);
  let total = messages.reduce((sum, m) => sum + size(m), 0);

  let start = 0;
  while (total > maxChars) {
    const next = messages.findIndex((m, i) => i > start && m.role === "user");
    if (next === -1) break;
    for (const m of messages.slice(start, next)) total -= size(m);
    start = next;
  }

  const kept = messages.slice(start);
  const latest = kept.map((m) => m.role).lastIndexOf("assistant");
  for (let i = 0; i < latest && total > maxChars; i++) {
    const m = kept[i];
    if (m.role !== "tool" || size(m) <= SMALL_RESULT) continue;
    total -= size(m) - REMOVED.length;
    kept[i] = { ...m, content: REMOVED };
  }
  return kept;
}

/** Conversation and running work of one IDE session's agent. Hiding its panel changes nothing. */
export function createIdeAgentStore(host: IdeAgentHost) {
  return createStore<IdeAgentState>((set, get) => {
    let nextId = 0;
    /** The conversation as the model sees it, without the system prompt */
    let history: AiMessage[] = [];
    let lastModel: string | null = null;
    let current: { controller: AbortController; done: Promise<void> } | null = null;
    const seen = new Map<string, string>();
    const approvals = new Map<string, (approved: boolean) => void>();
    /** Tool result behind each edit card, which learns what the user decided */
    const editResults = new Map<string, AiMessage>();

    const add = (message: Omit<AgentMessage, "id">): string => {
      const id = String(nextId++);
      set((s) => ({ messages: [...s.messages, { ...message, id }] }));
      return id;
    };
    const update = (id: string, change: (m: AgentMessage) => Partial<AgentMessage>) =>
      set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...change(m) } : m)) }));
    const remove = (id: string) =>
      set((s) => ({ messages: s.messages.filter((m) => m.id !== id) }));
    const setApproval = (id: string, change: Partial<AgentApproval>) =>
      update(id, (m) => ({ approval: m.approval && { ...m.approval, ...change } }));
    const setEdit = (id: string, change: Partial<AgentEdit>) =>
      update(id, (m) => ({ edit: m.edit && { ...m.edit, ...change } }));

    async function systemPrompt(workingDir: string, signal: AbortSignal): Promise<string> {
      const folder = await untilStopped(host.listDir(workingDir), signal)
        .then(describeEntries)
        .catch(() => "");
      signal.throwIfAborted();

      let prompt = `You are an expert AI coding assistant integrated in a remote server IDE. You help users read, understand, and edit code on remote servers via SFTP and SSH.

## Rules
- Be concise and direct. No unnecessary explanations.
- NEVER edit a file without reading all of it first.
- With edit_file, provide the complete new content of the file (not a diff or partial).
- After proposing edits, STOP. The user applies or dismisses them, and applied edits stay unsaved until the user saves.
- Commands and new files need the user's approval. If one is rejected, don't try to get the same result another way. Ask instead.
- When the user asks about code, use read_file and list_directory to gather context first.
- Use run_command for tasks like installing packages, running tests, or checking git status.
- If a tool fails, read the reason and adjust.
- Use code blocks with language identifiers for code snippets in your responses.
- When explaining changes, be brief: what changed and why.
- Limit yourself to about 5 file reads per reply. If you need more, summarize what you found and ask whether to continue.`;

      const file = host.activeFile();
      if (file) {
        prompt += `\n\n## Current context\nUser has this file open: ${file.path}`;
        const lines = file.content.split("\n").length;
        if (lines <= 100) {
          seen.set(file.path, file.content);
          prompt += `\nFile content:\n\`\`\`\n${file.content}\n\`\`\``;
        } else {
          prompt += `\nFile has ${lines} lines. Use read_file if you need its content.`;
        }
      }

      const { attachments } = get();
      if (attachments.length > 0) {
        prompt += `\n\n## Attached files\n${attachments.map((f) => `- ${f.path}`).join("\n")}\nUse read_file to read them when needed.`;
      }

      prompt += `\n\n<context>\nThe current date is ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}.
Remote server: ${host.serverName()}
Working directory: ${workingDir}`;
      if (folder) {
        prompt += `\nTop level of the working directory:\n\`\`\`\n${folder}\n\`\`\`\nUse list_directory or search_files to explore further.`;
      }
      return `${prompt}\n</context>`;
    }

    async function withApproval(
      signal: AbortSignal,
      request: ApprovalRequest,
      action: () => Promise<{ ok: boolean; output: string }>,
    ): Promise<string> {
      const ask = request.kind !== "command" || !get().allowCommands;
      const id = add({
        role: "assistant",
        content: "",
        approval: { ...request, status: ask ? "pending" : "running" },
      });
      if (ask) {
        const approved = await untilStopped(
          new Promise<boolean>((resolve) => approvals.set(id, resolve)),
          signal,
        ).catch(() => null);
        approvals.delete(id);
        if (approved === null || signal.aborted) {
          setApproval(id, { status: "stopped" });
          return NOT_RUN;
        }
        if (!approved) {
          setApproval(id, { status: "rejected" });
          return "The user rejected this, so it was not done.";
        }
        setApproval(id, { status: "running" });
      }
      const { ok, output } = await action();
      setApproval(id, {
        status: ok ? "done" : signal.aborted && request.kind === "command" ? "stopped" : "failed",
        output,
      });
      return output;
    }

    /** Stream one reply into its own bubble. A stopped reply keeps its text. */
    async function reply(model: string, system: string, signal: AbortSignal) {
      const info = getCachedModel(model);
      history = trimHistory(history, Math.min(400_000, (info?.contextLength ?? 100_000) * 2));
      const id = add({ role: "assistant", content: "", streaming: true });
      const text = () => get().messages.find((m) => m.id === id)?.content ?? "";

      let result: AiReply;
      try {
        result = await streamChat({
          model,
          messages: [{ role: "system", content: system }, ...history],
          tools: IDE_AGENT_TOOLS,
          signal,
          temperature: 0.3,
          maxTokens: Math.min(info?.maxOutput ?? 16000, 16000),
          onText: (chunk) => update(id, (m) => ({ content: m.content + chunk })),
        });
        signal.throwIfAborted();
        if (!result.content && !result.tool_calls) throw new Error("The model sent an empty reply.");
      } catch (err) {
        if (!signal.aborted) {
          update(id, () => ({ streaming: false, error: errorText(err) }));
        } else if (text()) {
          update(id, () => ({ streaming: false, stopped: true }));
          history.push({ role: "assistant", content: `${text()}\n\n[Stopped by the user]` });
        } else {
          remove(id);
        }
        throw err;
      }

      const { usage } = result;
      const cost =
        usage && info?.pricing
          ? usage.prompt_tokens * info.pricing.prompt +
            usage.completion_tokens * info.pricing.completion
          : undefined;
      set((s) => ({
        tokens: s.tokens + (usage?.total_tokens ?? 0),
        cost: s.cost + (cost ?? 0),
      }));
      const workingDir = host.workingDir();
      update(id, () => ({
        streaming: false,
        content: result.content ?? "",
        model,
        tokens: usage?.total_tokens,
        cost,
        tools: result.tool_calls?.map((call) => ({
          name: call.function.name,
          path: toolPath(call, workingDir),
        })),
      }));
      return result;
    }

    async function work(model: string, signal: AbortSignal) {
      const workingDir = host.workingDir();
      const system = await systemPrompt(workingDir, signal);

      for (let step = 0; step < MAX_STEPS; step++) {
        const { content, tool_calls: calls, raw } = await reply(model, system, signal);
        history.push({ role: "assistant", content, tool_calls: calls, raw });
        if (!calls) return;

        // Every call needs a result, also those that a stop leaves undone.
        const results = calls.map(
          (call): AiMessage => ({ role: "tool", content: NOT_RUN, tool_call_id: call.id }),
        );
        history.push(...results);

        let proposed = false;
        for (const [i, call] of calls.entries()) {
          signal.throwIfAborted();
          const isEdit = ["edit_file", "create_file"].includes(call.function.name);
          if (proposed && !isEdit) {
            results[i].content = "Not run: an edit is waiting for the user's review.";
            continue;
          }
          const run: ToolRun = {
            host,
            workingDir,
            signal,
            seen,
            withApproval: (request, action) => withApproval(signal, request, action),
            proposeEdit: (edit) => {
              const id = add({
                role: "assistant",
                content: "",
                edit: { ...edit, status: "pending" },
              });
              editResults.set(id, results[i]);
              proposed = true;
            },
          };
          try {
            results[i].content = await executeIdeTool(call, run);
          } catch (err) {
            signal.throwIfAborted();
            results[i].content = toolFailure(err);
          }
        }
        signal.throwIfAborted();
        if (proposed) return;
      }
      add({ role: "assistant", content: "", paused: true });
    }

    function run() {
      const { model, problem } = agentModel(get().pickedModel);
      if (current || !model || problem) return;
      // Raw replies only make sense to the model that sent them.
      if (model !== lastModel) for (const m of history) delete m.raw;
      lastModel = model;

      const controller = new AbortController();
      const { signal } = controller;
      set((s) => ({
        running: true,
        messages: s.messages.filter((m) => !m.error && !m.paused),
      }));
      const done = work(model, signal)
        .catch((err) => {
          const last = get().messages[get().messages.length - 1];
          if (signal.aborted) {
            if (!last?.stopped && last?.approval?.status !== "stopped") {
              add({ role: "assistant", content: "", stopped: true });
            }
          } else if (!last?.error) {
            add({ role: "assistant", content: "", error: errorText(err) });
          }
        })
        .finally(() => {
          current = null;
          set({ running: false, stopping: false });
        });
      current = { controller, done };
    }

    return {
      messages: [],
      input: "",
      attachments: [],
      pickedModel: null,
      tokens: 0,
      cost: 0,
      running: false,
      stopping: false,
      allowCommands: false,

      setInput: (input) => set({ input }),
      attach: (file) =>
        set((s) => ({
          attachments: s.attachments.some((f) => f.path === file.path)
            ? s.attachments
            : [...s.attachments, file],
        })),
      detach: (path) =>
        set((s) => ({ attachments: s.attachments.filter((f) => f.path !== path) })),
      pickModel: (pickedModel) => set({ pickedModel }),

      send: () => {
        const content = get().input.trim();
        const { model, problem } = agentModel(get().pickedModel);
        if (!content || current || !model || problem) return;
        // Providers only want raw replies back within one tool loop.
        for (const m of history) delete m.raw;
        history.push({ role: "user", content });
        set({ input: "" });
        add({ role: "user", content });
        run();
      },

      resume: run,

      stop: () => {
        if (!current || current.controller.signal.aborted) return;
        set({ stopping: true });
        current.controller.abort();
      },

      answerApproval: (id, approved) => approvals.get(id)?.(approved),
      setAllowCommands: (allowCommands) => set({ allowCommands }),

      applyEdit: async (id) => {
        const edit = get().messages.find((m) => m.id === id)?.edit;
        if (edit?.status !== "pending") return;
        const result = editResults.get(id);
        setEdit(id, { status: "applying", error: undefined });
        try {
          if (await host.applyEdit(edit)) {
            seen.set(edit.path, edit.content);
            setEdit(id, { status: "applied" });
            if (result) {
              result.content =
                "The user applied this edit. It is in the editor and stays unsaved until the user saves it.";
            }
          } else {
            seen.delete(edit.path);
            setEdit(id, { status: "outdated" });
            if (result) {
              result.content =
                "Not applied: the file changed after this edit was proposed. Read it again before proposing a new edit.";
            }
          }
        } catch (err) {
          setEdit(id, { status: "pending", error: serverErrorText(err) });
        }
      },

      dismissEdit: (id) => {
        const edit = get().messages.find((m) => m.id === id)?.edit;
        if (edit?.status !== "pending") return;
        setEdit(id, { status: "dismissed", error: undefined });
        const result = editResults.get(id);
        if (result) result.content = "The user dismissed this edit. It was not applied.";
      },

      newChat: async () => {
        get().stop();
        await current?.done;
        history = [];
        seen.clear();
        editResults.clear();
        set({ messages: [], attachments: [], tokens: 0, cost: 0 });
      },
    };
  });
}
