import { lineDiff } from "@/components/server/ide/lineDiff";
import { getServerById } from "@/db/queries/servers";
import { connectionSettings } from "@/lib/aiServerSessions";
import { filesProtocol } from "@/lib/serverConnect";
import { serverErrorText } from "@/lib/serverErrors";
import type { ServerCredentialRow } from "@/types/db";
import type { Approval, ItemRef, ToolArgs, ToolContext, ToolOutcome, ToolSpec } from "./types";

interface PreparedTool<P> extends Omit<ToolSpec, "approval" | "run"> {
  /** Check the arguments and work out what the call will do. Must change nothing. */
  prepare: (args: ToolArgs, ctx: ToolContext) => Promise<P>;
  approval?: (plan: P, args: ToolArgs) => Approval | null;
  run: (plan: P, args: ToolArgs, ctx: ToolContext) => Promise<ToolOutcome>;
}

/**
 * A tool that plans first. The plan the user agreed to is the one that runs,
 * even when the server's settings are edited while the question is open.
 */
export function preparedTool<P>({ prepare, approval, run, ...spec }: PreparedTool<P>): ToolSpec {
  const plans = new WeakMap<ToolContext, Promise<P>>();
  const planFor = (args: ToolArgs, ctx: ToolContext) => {
    let plan = plans.get(ctx);
    if (!plan) plans.set(ctx, (plan = prepare(args, ctx)));
    return plan;
  };
  return {
    ...spec,
    approval: approval && (async (args, ctx) => approval(await planFor(args, ctx), args)),
    run: async (args, ctx) => {
      const { data, change } = await readable(planFor(args, ctx).then((plan) => run(plan, args, ctx)));
      const undo = change?.undo;
      return { data, change: change && { ...change, undo: undo && (() => readable(undo())) } };
    },
  };
}

/** Backend errors start with codes that mean nothing to a reader. */
async function readable<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw err instanceof Error ? err : new Error(serverErrorText(err));
  }
}

export async function findServer(id: string): Promise<ServerCredentialRow> {
  const server = await getServerById(id);
  if (!server) throw new Error(`There is no server with id ${id}. Use list_servers to get valid ids.`);
  return server;
}

/** Find a server that can do something only SSH can. */
export async function findSshServer(id: string, action: string, instead = ""): Promise<ServerCredentialRow> {
  const server = await findServer(id);
  if (filesProtocol(server) === "ftp") {
    throw new Error(
      `${server.name} is an ${server.protocol.toUpperCase()} server, which can't ${action}. ${instead}`.trim(),
    );
  }
  return server;
}

export const serverItem = ({ id, name }: ServerCredentialRow): ItemRef => ({
  kind: "server",
  id,
  title: name,
});

export const serverAddress = ({ username, host, port }: ServerCredentialRow) =>
  `${username}@${host}:${port}`;

const SECRET_FILE =
  /^(\.env.*|.*\.env|\.?envrc|.*\.(pem|key|ppk|p12|pfx|jks|keystore|kdbx|ovpn|tfvars|tfstate)|id_(rsa|dsa|ecdsa|ed25519)[^.]*|ssh_host_.*_key|\.?credentials?(\..*)?|\.?secrets?(\..*)?|service-account.*\.json|\.netrc|_netrc|\.pgpass|\.my\.cnf|\.npmrc|\.pypirc|\.htpasswd|\.git-credentials|\.dockercfg|\.vault-token|\.(bash|zsh|mysql|psql)_history|kubeconfig|environ|wp-config.*\.php|g?shadow-?|master\.key)(\.(bak|old|orig|save|swp)|~)?$/i;
const SECRET_FOLDER = /\/(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.azure)(\/|$)/i;

/** Whether a file usually holds passwords or keys, judging by its path. */
export const isSecretFile = (path: string) =>
  SECRET_FILE.test(path.slice(path.lastIndexOf("/") + 1)) ||
  (SECRET_FOLDER.test(path) && !/\.pub$/.test(path));

/** Asked every time. */
export const secretApproval = (server: ServerCredentialRow, path: string): Approval => ({
  title: `Read ${path} on ${server.name}?`,
  description: `This usually holds passwords or keys. Its content is sent to your AI provider and stays in this chat.\n${serverAddress(server)}`,
  confirmLabel: "Allow once",
});

/** Asked once per server and chat, and again when the server gets another address or login. */
export function readApproval(server: ServerCredentialRow, title: string): Approval {
  return {
    title,
    description: `Badami logs in to ${serverAddress(server)}. What the assistant reads there is sent to your AI provider.`,
    confirmLabel: "Allow",
    remember: {
      key: `server:${server.id}:read:${connectionSettings(server)}`,
      label: `Allow connecting to and reading ${server.name} for the rest of this chat`,
    },
  };
}

const DIFF_MARKS = { same: "  ", added: "+ ", removed: "- ", gap: "…" };

export function diffText(before: string, after: string): string {
  return lineDiff(before, after)
    .map((line) => DIFF_MARKS[line.type] + line.text)
    .join("\n");
}

export const SERVER_ID = { type: "string", description: "Id from list_servers" };

/** The part of a list that was asked for, and how to get the rest. */
export function page<T>(items: T[], args: ToolArgs, defaultLimit: number, maxLimit: number) {
  const offset = Math.max(0, Math.trunc(args.offset ?? 0));
  const limit = Math.min(maxLimit, Math.max(1, Math.trunc(args.limit ?? defaultLimit)));
  const end = offset + limit;
  return {
    total: items.length,
    ...(end < items.length && { next_offset: end }),
    items: items.slice(offset, end),
  };
}

export const pageProperties = (defaultLimit: number, maxLimit: number) => ({
  limit: { type: "integer", description: `Default ${defaultLimit}, at most ${maxLimit}` },
  offset: { type: "integer", description: "Skip this many, to get the next part" },
});

const MAX_TEXT = 20_000;

/** The start of a text that fits in a tool result, where quotes and line breaks take more room. */
export function fitText(text: string): string {
  let shown = text.slice(0, MAX_TEXT);
  for (let size = JSON.stringify(shown).length; size > MAX_TEXT + 2; size = JSON.stringify(shown).length) {
    shown = shown.slice(0, Math.max(1, Math.floor((shown.length * MAX_TEXT) / size)));
  }
  return shown;
}
