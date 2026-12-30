import type { AiMessage, AiTool } from "@/lib/aiClient";
import { errorText } from "@/lib/errors";
import { apiTools } from "./api";
import { appTools } from "./app";
import { credentialsTools } from "./credentials";
import { databaseTools } from "./database";
import { localDevTools } from "./localDev";
import { projectsTools } from "./projects";
import { serversTools } from "./servers";
import { tasksTools } from "./tasks";
import {
  SecretError,
  type Approval,
  type ToolArgs,
  type ToolChange,
  type ToolModule,
  type ToolSpec,
} from "./types";

/** Always available. The rest is loaded when needed: providers limit the number of tools. */
const CORE: ToolModule[] = [appTools, tasksTools, projectsTools];
const OPTIONAL: ToolModule[] = [
  serversTools,
  credentialsTools,
  apiTools,
  databaseTools,
  localDevTools,
];

const LOAD = "use_module";
const moduleOf = new Map<string, ToolModule>();
const specs = new Map<string, ToolSpec>();
for (const module of [...CORE, ...OPTIONAL]) {
  for (const spec of module.tools) {
    if (specs.has(spec.name)) throw new Error(`Two AI tools are named ${spec.name}`);
    specs.set(spec.name, spec);
    moduleOf.set(spec.name, module);
  }
}

const toAiTool = ({ name, description, properties, required }: ToolSpec): AiTool => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

const loadTool: AiTool = {
  type: "function",
  function: {
    name: LOAD,
    description: `Get the tools for another part of Badami. Call this before saying that something is not possible. Modules:\n${OPTIONAL.map((m) => `- ${m.name}: ${m.description}`).join("\n")}`,
    parameters: {
      type: "object",
      properties: { module: { type: "string", enum: OPTIONAL.map((m) => m.name) } },
      required: ["module"],
    },
  },
};

/** The tools to offer: the basic ones, and the modules this conversation has used. */
export function toolsFor(messages: AiMessage[]): AiTool[] {
  const used = new Set<ToolModule | undefined>();
  for (const call of messages.flatMap((m) => m.tool_calls ?? [])) {
    const { name } = call.function;
    if (name !== LOAD) used.add(moduleOf.get(name));
    else used.add(OPTIONAL.find((m) => m.name === parseArgs(call.function.arguments)?.module));
  }
  const modules = [...CORE, ...OPTIONAL.filter((m) => used.has(m))];
  return [loadTool, ...modules.flatMap((m) => m.tools.map(toAiTool))];
}

export function busyLabel(name: string): string {
  if (name === LOAD) return "Getting tools";
  // Older chats name tools that no longer exist.
  return specs.get(name)?.busy ?? name.replace(/_/g, " ");
}

export interface ToolResult {
  status: "done" | "failed" | "rejected";
  /** For the model */
  content: string;
  change?: ToolChange;
  undo?: () => Promise<void>;
  /** The call was refused because its arguments contain a secret */
  hasSecret?: boolean;
}

export interface ToolHost {
  signal: AbortSignal;
  /** Ask the user. Null when they refuse. Rejects when the reply is stopped. */
  approve: (approval: Approval) => Promise<Record<string, string> | null>;
}

const MAX_RESULT = 30_000;

/** Run one tool call. Rejects only when the reply was stopped. */
export async function executeTool(name: string, json: string, host: ToolHost): Promise<ToolResult> {
  const failed = (error: string): ToolResult => ({
    status: "failed",
    content: JSON.stringify({ error }),
  });
  const args = parseArgs(json);
  if (!args) return failed("The arguments are not valid JSON. The reply may have been cut off.");
  if (name === LOAD) {
    const module = OPTIONAL.find((m) => m.name === args.module);
    if (!module) return failed(`Unknown module: ${args.module}`);
    return {
      status: "done",
      content: JSON.stringify({ now_available: module.tools.map((t) => t.name) }),
    };
  }
  const spec = specs.get(name);
  if (!spec) return failed(`Unknown tool: ${name}`);
  const problem = checkArgs(spec, args);
  if (problem) return failed(problem);

  try {
    const ctx = { signal: host.signal, inputs: {} as Record<string, string> };
    const approval = await spec.approval?.(args, ctx);
    host.signal.throwIfAborted();
    if (approval) {
      const inputs = await host.approve(approval);
      if (!inputs) {
        return {
          status: "rejected",
          content: JSON.stringify({ error: "The user refused this. Nothing was changed. Do not try it again." }),
        };
      }
      ctx.inputs = inputs;
    }
    const { data, change } = await spec.run(args, ctx);
    const text = JSON.stringify(data ?? { success: true });
    const { undo, ...shown } = change ?? {};
    return {
      status: "done",
      content:
        text.length <= MAX_RESULT
          ? text
          : `${text.slice(0, MAX_RESULT)}\n[Cut off: ${text.length - MAX_RESULT} more characters. Ask for less at a time.]`,
      change: change && (shown as ToolChange),
      undo,
    };
  } catch (err) {
    host.signal.throwIfAborted();
    console.error(`AI tool ${name} failed`, err);
    return { ...failed(errorText(err)), hasSecret: err instanceof SecretError };
  }
}

function parseArgs(json: string): ToolArgs | null {
  try {
    const args = JSON.parse(json || "{}");
    return args && typeof args === "object" && !Array.isArray(args) ? args : null;
  } catch {
    return null;
  }
}

/** Models leave out or invent arguments, and a wrong status would hide a task from every list. */
function checkArgs({ properties, required = [] }: ToolSpec, args: ToolArgs): string | null {
  const missing = required.filter((key) => args[key] === undefined || args[key] === null);
  if (missing.length > 0) return `Missing: ${missing.join(", ")}`;
  for (const [key, value] of Object.entries(args)) {
    const schema = properties[key] as { type?: string; enum?: unknown[] } | undefined;
    if (!schema) return `Unknown argument: ${key}`;
    if (value === null || value === undefined) continue;
    if (schema.enum && !schema.enum.includes(value)) {
      return `${key} must be one of: ${schema.enum.join(", ")}`;
    }
    const type = Array.isArray(value) ? "array" : typeof value;
    const expected = schema.type === "integer" ? "number" : schema.type;
    if (expected && type !== expected) return `${key} must be of type ${schema.type}`;
  }
  return null;
}
