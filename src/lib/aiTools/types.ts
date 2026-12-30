/** Kinds of items the assistant can link to and open. */
export const ITEM_KINDS = [
  "project",
  "page",
  "task",
  "server",
  "credential",
  "api_request",
  "db_connection",
  "local_site",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface ItemRef {
  kind: ItemKind;
  id: string;
  title: string;
}

/** A value the user types in the approval card. The model never sees it. */
export interface ApprovalInput {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
}

/** What the user has to agree to before a tool runs. */
export interface Approval {
  /** A question that names the action and the item, such as `Delete "Alpha"?` */
  title: string;
  /** What it affects, such as "This also deletes 12 tasks." */
  description?: string;
  /** The exact command, SQL, or content that will run */
  code?: string;
  /** Names the action, such as "Delete project" */
  confirmLabel: string;
  destructive?: boolean;
  inputs?: ApprovalInput[];
  /**
   * Lets the user allow this for the rest of the chat. `key` is what they
   * allow, such as `server:<id>:read`. Never set it for something destructive.
   */
  remember?: { key: string; label: string };
}

export interface ToolContext {
  signal: AbortSignal;
  /** What the user typed in the approval card, by input key */
  inputs: Record<string, string>;
}

/** Something that was changed, shown as a card in the chat. */
export interface ToolChange {
  /** Past tense and specific, such as `Created task "Buy milk"` */
  summary: string;
  item?: ItemRef;
}

export interface ToolOutcome {
  /** For the model, as JSON. Never put secrets in it. */
  data: unknown;
  change?: ToolChange & {
    /** Put everything back. Rejects when that is no longer possible. */
    undo?: () => Promise<void>;
  };
}

export type ToolArgs = Record<string, any>;

/** Thrown when the arguments contain, or may contain, a secret. The chat then doesn't keep them. */
export class SecretError extends Error {}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON schema of the arguments. Required ones and enums are checked before `run`. */
  properties: Record<string, object>;
  required?: string[];
  /** Shown while it runs, such as "Searching tasks" */
  busy: string;
  /** Runs without asking when this is missing or resolves to null. */
  approval?: (args: ToolArgs, ctx: ToolContext) => Promise<Approval | null> | Approval | null;
  /** Throw an Error with a message the model can act on when it fails. */
  run: (args: ToolArgs, ctx: ToolContext) => Promise<ToolOutcome>;
}

/** Tools of one part of the app. The model loads a module before using it. */
export interface ToolModule {
  name: string;
  /** Tells the model when to load it */
  description: string;
  tools: ToolSpec[];
}
