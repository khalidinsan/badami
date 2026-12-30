import type { AiTool, AiToolCall } from "@/lib/aiClient";
import {
  isFileExists,
  isSessionLost,
  shellQuote,
  type CommandResult,
} from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileEntry } from "@/types/server";

function tool(
  name: string,
  description: string,
  properties: Record<string, { type: string; description: string }>,
  required: string[],
): AiTool {
  return {
    type: "function",
    function: { name, description, parameters: { type: "object", properties, required } },
  };
}

export const IDE_AGENT_TOOLS: AiTool[] = [
  tool(
    "read_file",
    "Read part of a file on the remote server. Read a large file in several calls with different ranges.",
    {
      path: { type: "string", description: "Absolute path to the file" },
      start_line: { type: "number", description: "Start line number (0-based). Default 0." },
      end_line: { type: "number", description: "End line number (0-based, inclusive). Default 200." },
    },
    ["path"],
  ),
  tool(
    "list_directory",
    "List files and folders in a directory on the remote server",
    { path: { type: "string", description: "Absolute path to the directory" } },
    ["path"],
  ),
  tool(
    "search_files",
    "Search for files by name pattern in a directory recursively using the find command",
    {
      directory: { type: "string", description: "Directory to search in" },
      pattern: { type: "string", description: "File name pattern (glob, e.g. *.ts)" },
    },
    ["directory", "pattern"],
  ),
  tool(
    "edit_file",
    "Propose new content for an existing file. The user reviews it and applies or dismisses it.",
    {
      path: { type: "string", description: "Absolute path to the file to edit" },
      new_content: { type: "string", description: "The complete new file content" },
      description: { type: "string", description: "Brief description of what was changed" },
    },
    ["path", "new_content"],
  ),
  tool(
    "create_file",
    "Create a new file on the remote server. The user has to approve it. If the file already exists, this becomes an edit proposal.",
    {
      path: { type: "string", description: "Absolute path for the new file" },
      content: { type: "string", description: "The file content to write" },
    },
    ["path", "content"],
  ),
  tool(
    "run_command",
    "Run a shell command on the remote server, in the working directory. The user has to approve it. Returns stdout, stderr, and the exit code.",
    { command: { type: "string", description: "Shell command to execute" } },
    ["command"],
  ),
];

export interface EditProposal {
  path: string;
  /** The text the edit was made for. A file that differs from it must not be overwritten. */
  base: string;
  content: string;
  description: string;
}

/** What the agent can reach. Provided by the IDE session it belongs to. */
export interface IdeAgentHost {
  serverName: () => string;
  workingDir: () => string;
  activeFile: () => { path: string; content: string } | null;
  readText: (path: string) => Promise<string>;
  listDir: (path: string) => Promise<FileEntry[]>;
  /** Run a command that changes nothing */
  query: (command: string) => Promise<CommandResult>;
  runCommand: (command: string, dir: string) => Promise<CommandResult>;
  /** Rejects when the file exists */
  createFile: (path: string, content: string) => Promise<void>;
  /** False when the file no longer matches `base`. Then nothing was changed. */
  applyEdit: (edit: EditProposal) => Promise<boolean>;
}

export interface ApprovalRequest {
  kind: "command" | "create";
  /** The command, or the content of the new file */
  text: string;
  /** The folder it runs in, or the path of the new file */
  target: string;
}

export interface ToolRun {
  host: IdeAgentHost;
  workingDir: string;
  signal: AbortSignal;
  /** Text of each file as the agent last saw it */
  seen: Map<string, string>;
  /** Ask the user first, then act. Resolves to what the agent should know about it. */
  withApproval: (
    request: ApprovalRequest,
    action: () => Promise<{ ok: boolean; output: string }>,
  ) => Promise<string>;
  proposeEdit: (edit: EditProposal) => void;
}

const MAX_OUTPUT = 30_000;
const MAX_ENTRIES = 200;

/** Reject as soon as the run is stopped, even while the server is still busy. */
export function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Make a path absolute and drop `.` and `..`, so a file always has one name. */
export function resolvePath(dir: string, path: string): string {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${dir}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

export function toolArguments(call: AiToolCall): Record<string, unknown> | null {
  try {
    const args = JSON.parse(call.function.arguments || "{}");
    return args && typeof args === "object" ? args : null;
  } catch {
    return null;
  }
}

/** File or folder a tool call is about, to show next to its name. */
export function toolPath(call: AiToolCall, workingDir: string): string | undefined {
  const args = toolArguments(call);
  const path = args?.path ?? args?.directory;
  return typeof path === "string" ? resolvePath(workingDir, path) : undefined;
}

/** Keep the start and the end of a long text, and say how much is left out. */
export function clip(text: string, max = MAX_OUTPUT): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n[... ${text.length - 2 * half} characters left out ...]\n${text.slice(-half)}`;
}

function describeResult({ stdout, stderr, exit_code, truncated }: CommandResult): string {
  return [
    clip(stdout.trimEnd()),
    clip(stderr.trimEnd()),
    truncated && "[Output was cut off]",
    exit_code !== 0 && `[Exit code ${exit_code}]`,
  ]
    .filter(Boolean)
    .join("\n") || "(no output)";
}

/**
 * Run one tool call. Resolves to the result for the model. Rejects when the
 * tool failed or was stopped.
 */
export async function executeIdeTool(call: AiToolCall, run: ToolRun): Promise<string> {
  const { host, signal, seen } = run;
  const args = toolArguments(call);
  const name = call.function.name;
  const definition = IDE_AGENT_TOOLS.find((t) => t.function.name === name);
  if (!definition) return `Unknown tool: ${name}`;
  const { required } = definition.function.parameters as { required: string[] };
  if (!args || required.some((key) => typeof args[key] !== "string")) {
    return `The arguments were incomplete, probably because the reply was cut off. ${name} needs ${required.join(", ")}.`;
  }
  const text = (key: string) => args[key] as string;
  const path = resolvePath(run.workingDir, String(args.path ?? args.directory ?? ""));

  switch (name) {
    case "read_file": {
      const content = await untilStopped(host.readText(path), signal);
      seen.set(path, content);
      const lines = content.split("\n");
      const start = Math.max(0, Number(args.start_line) || 0);
      const end = Math.min(lines.length - 1, Number(args.end_line ?? 200) || 0);
      return `[Lines ${start}-${end} of ${lines.length} total]\n${clip(lines.slice(start, end + 1).join("\n"))}`;
    }

    case "list_directory": {
      const items = await untilStopped(host.listDir(path), signal);
      if (items.length === 0) return "(empty folder)";
      return describeEntries(items);
    }

    case "search_files": {
      const result = await untilStopped(
        host.query(
          `find ${shellQuote(path)} -name ${shellQuote(text("pattern"))} -type f | head -n 50`,
        ),
        signal,
      );
      return result.stdout || result.stderr ? describeResult(result) : "No files found";
    }

    case "edit_file": {
      const base = await untilStopped(host.readText(path), signal);
      const known = seen.get(path);
      if (known === undefined) return "Nothing was changed. Read the file before editing it.";
      if (known !== base) {
        return "Nothing was changed. The file is different from when you read it. Read it again, then redo the edit.";
      }
      if (text("new_content") === base) return "The new content is the same as the current one.";
      run.proposeEdit({
        path,
        base,
        content: text("new_content"),
        description: typeof args.description === "string" ? args.description : "",
      });
      return PENDING_REVIEW;
    }

    case "create_file": {
      const content = text("content");
      // Unreadable can mean missing. The server still refuses to replace anything.
      const existing = await untilStopped(host.readText(path), signal).catch((err) => {
        signal.throwIfAborted();
        if (isSessionLost(err)) throw err;
        return null;
      });
      if (existing !== null) {
        if (existing === content) return "The file already exists with exactly this content.";
        run.proposeEdit({
          path,
          base: existing,
          content,
          description: "This file already exists. Applying replaces its content.",
        });
        return `The file already exists. ${PENDING_REVIEW}`;
      }
      return run.withApproval({ kind: "create", text: content, target: path }, async () => {
        try {
          await host.createFile(path, content);
          seen.set(path, content);
          return { ok: true, output: `Created ${path}` };
        } catch (err) {
          const reason = isFileExists(err)
            ? "A file with this name already exists, and it can't be opened as text."
            : serverErrorText(err);
          return { ok: false, output: `Couldn't create the file. ${reason}` };
        }
      });
    }

    default: {
      const command = text("command");
      return run.withApproval({ kind: "command", text: command, target: run.workingDir }, async () => {
        try {
          const result = await untilStopped(host.runCommand(command, run.workingDir), signal);
          return { ok: result.exit_code === 0, output: describeResult(result) };
        } catch (err) {
          if (signal.aborted) {
            return {
              ok: false,
              output: "Stopped waiting for this command. It may still be running on the server.",
            };
          }
          return {
            ok: false,
            output: isSessionLost(err)
              ? "The connection dropped. The command may or may not have finished."
              : `Couldn't run the command. ${serverErrorText(err)}`,
          };
        }
      });
    }
  }
}

export const PENDING_REVIEW =
  "The edit is shown to the user for review. It has not been applied. Stop here and wait.";

export function describeEntries(items: FileEntry[]): string {
  const names = items
    .slice(0, MAX_ENTRIES)
    .map((i) => (i.kind === "directory" ? `${i.name}/` : i.name));
  if (items.length > MAX_ENTRIES) names.push(`... and ${items.length - MAX_ENTRIES} more`);
  return names.join("\n");
}

export const toolFailure = (err: unknown) => `Failed: ${serverErrorText(err)}`;
