import dayjs from "dayjs";
import * as credentialQueries from "@/db/queries/credentials";
import { getProjectById, getProjects } from "@/db/queries/projects";
import {
  looksLikeToken,
  MASK,
  maskText,
  maskValue,
  unmaskText,
  unmaskValue,
} from "@/lib/apiSecrets";
import {
  emptyPatch,
  forgetValues,
  metaOf,
  readCredential,
  readField,
  savePatch,
  undoPatch,
  type CredentialMeta,
  type CredentialPatch,
  type StoredCredential,
} from "@/lib/credentialPatch";
import {
  copyText,
  decryptStored,
  DEFAULT_PASSWORD_OPTIONS,
  envFileText,
  generatePassword,
  generateTotpCode,
  resolveCredentialField,
  type PasswordOptions,
} from "@/lib/credentialSecret";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { emitDataChanged } from "@/lib/dataEvents";
import { today } from "@/lib/dateUtils";
import { isDeviceKeyMissing } from "@/lib/deviceKey";
import { errorText } from "@/lib/errors";
import { openTarget } from "@/lib/openTarget";
import { useCredentialStore, type TotpInput } from "@/stores/credentialStore";
import {
  CREDENTIAL_TYPE_LABELS,
  ENVIRONMENT_LABELS,
  type CredentialType,
} from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { itemUrl } from "./items";
import {
  SecretError,
  type Approval,
  type ToolArgs,
  type ToolModule,
  type ToolOutcome,
  type ToolSpec,
} from "./types";

const TYPES = Object.keys(CREDENTIAL_TYPE_LABELS) as CredentialType[];
const ENVIRONMENTS = Object.keys(ENVIRONMENT_LABELS);
const ALGORITHMS = ["SHA1", "SHA256", "SHA512"];
const NOTES_LENGTH = 4000;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const itemOf = ({ id, name }: Pick<CredentialRow, "id" | "name">) =>
  ({ kind: "credential", id, title: name }) as const;

// ─── Vault ──────────────────────────────────────────────────────────

async function openedVault() {
  if (useCredentialStore.getState().vaultStatus === "unknown") {
    await useCredentialStore.getState().initVault();
  }
  return useCredentialStore.getState();
}

async function requireUnlocked() {
  const { vaultStatus, vaultError } = await openedVault();
  if (vaultStatus === "unlocked") return;
  if (vaultStatus === "locked") {
    throw new Error(
      "The vault is locked. Ask the user to unlock it with their master password in Credentials, then try again. show_vault_unlock opens that screen. Never ask for the password in the chat.",
    );
  }
  const reason = isDeviceKeyMissing(vaultError)
    ? "The key for the saved secrets isn't on this computer."
    : errorText(vaultError);
  throw new Error(
    `The vault didn't open: ${reason} show_vault_unlock opens the screen where the user can fix it.`,
  );
}

async function findCredential(id: string): Promise<StoredCredential> {
  const stored = await readCredential(id);
  if (!stored) throw new Error(`No credential has the id ${id}. list_credentials lists valid ids.`);
  return stored;
}

// ─── Secrets in the wrong place ─────────────────────────────────────

const SECRET_VALUES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\b(?:sk|rk)[-_][\w-]{16,}/,
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|npm_|AIza)[\w-]{10,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}/,
  /:\/\/[^\s/:@]*:[^\s/@]+@/,
  /\botpauth:\/\//i,
  /\b(?:password|passwd|pwd|passphrase|passcode|secret|token|api[ _-]?key|sandi|pin)\b\s*(?:[:=]\s*\S{3,}|(?:is|adalah)\s+(?=\S*[\d!@#$%^&*])\S{4,})/i,
  /(?<![\w/.?&=-])(?=[^\s]*[a-z])(?=[^\s]*[A-Z])(?=[^\s]*\d)[\w+=-]{24,}/,
];
const SECRET_LABEL =
  /password|passwd|passphrase|passcode|secret|token|api[ _-]?key|private[ _-]?key|sandi|\b(?:pin|cvv|pwd)\b/i;

/** Refuse a secret that would be saved unencrypted. The error doesn't repeat it. */
function refuseSecret(where: string, text: string, current?: string | null) {
  const found = SECRET_VALUES.map((pattern) => pattern.exec(text)?.[0]).find(
    (match) => match && !current?.includes(match),
  );
  if (!found) return;
  throw new SecretError(
    `The ${where} looks like it contains a secret, and it isn't encrypted. Don't pass secrets in arguments: name the secret field in ask_for (or add it as a secret custom field), and the approval card asks the user to type it. If it isn't a secret, word it differently.`,
  );
}

/** Such as "password: x", "kata sandi adalah x9", or "PIN 4821" */
const SECRET_IN_SENTENCE =
  /\b(?:password|passwd|pwd|passphrase|passcode|secret|token|api[ _-]?key|sandi|pin)(?:nya)?(?:\s*[:=]\s*(\S{4,})|\s+(?:(?:is|adalah)\s+)?(?=\S*[\d!@#$%^&*])(\S{4,}))/gi;

/** Values in stored text to hide besides those that `maskText` recognizes. */
function secretsIn(text: string, stored: string[]): string[] {
  const found = [...text.matchAll(SECRET_IN_SENTENCE)].map((m) =>
    (m[1] ?? m[2]).replace(/[.,;)]+$/, ""),
  );
  for (const [, name, value] of text.matchAll(/[?&#]([^\s=&#]+)=([^\s&#]+)/g)) {
    if (looksLikeToken(value) || (/^(?:key|code)$/i.test(name) && value.length >= 8)) {
      found.push(value);
    }
  }
  for (const word of text.split(/[\s"'`,;()<>]+/)) {
    const value = word.replace(/[.:]+$/, "");
    // A path is not a token
    if (looksLikeToken(value) && !/^[^+=]*\/[^+=]*$/.test(value)) found.push(value);
  }
  return [...stored, ...found.filter((v) => v.length >= 4 && !v.includes(MASK))];
}

const hide = (text: string, stored: string[] = []) => maskText(text, secretsIn(text, stored));
const hideField = (key: string, value: string, stored: string[] = []) =>
  maskValue(key, value, secretsIn(value, stored));

/** Put hidden parts back in text that the model got from `hide` and edited. */
function unhide(where: string, text: string, saved: string, stored: string[], key?: string): string {
  if (!text.includes(MASK)) return text;
  const show = (value: string) =>
    key === undefined ? hide(value, stored) : hideField(key, value, stored);
  try {
    const known = secretsIn(saved, stored);
    const restored =
      key === undefined ? unmaskText(text, saved, known) : unmaskValue(key, text, saved, known);
    // Moved elsewhere, a secret would no longer be recognized and hidden
    if (show(restored) === show(text)) return restored;
  } catch {
    // Reported below
  }
  throw new Error(
    `${MASK} in the ${where} stands for a hidden value. Keep the text around it as it is, or ask the user to edit it in Credentials.`,
  );
}

/** Decrypted secrets, to find them in notes and other text. Short ones are part of normal words. */
async function secretsOf({ fields, envVars }: StoredCredential): Promise<string[]> {
  const values = await Promise.all([
    ...fields.filter((f) => f.encrypted_value).map(readField),
    ...envVars.map((v) => decryptStored(v.encrypted_value, v.iv)),
  ]);
  return values.filter((v): v is string => v !== null && v.length >= 6);
}

// ─── Reading ────────────────────────────────────────────────────────

const daysLeft = (date: string) => dayjs(date).startOf("day").diff(dayjs(today()), "day");

function summaryOf(credential: CredentialRow, projects: Map<string, string>) {
  const { id, name, type, username, url, service_name, project_id, expires_at } = credential;
  const { environment, tags } = metaOf(credential);
  return {
    id,
    name,
    type,
    username: username ? hideField("username", username) : undefined,
    url: url ? hideField("url", url) : undefined,
    service_name: service_name ? hideField("service_name", service_name) : undefined,
    environment: environment === "none" ? undefined : environment,
    project: project_id ? { id: project_id, name: projects.get(project_id) } : undefined,
    tags: tags.length > 0 ? tags : undefined,
    expires_at: expires_at ?? undefined,
    days_left: expires_at ? daysLeft(expires_at) : undefined,
    has_totp: credential.has_totp === 1,
    has_notes: !!credential.notes,
  };
}

type Status = "set" | "empty" | "unreadable";
const statusOf = (value: string | null): Status =>
  value === null ? "unreadable" : value === "" ? "empty" : "set";

interface Field {
  key: string;
  label: string;
  secret: boolean;
  /** Added by the user, so not part of the credential type */
  custom: boolean;
  options?: string[];
}

function fieldsOf(type: CredentialType, stored: StoredCredential | null): Field[] {
  const schema = CREDENTIAL_FIELD_SCHEMAS[type];
  return [
    ...schema.map(({ key, label, sensitive, options }) => ({
      key,
      label,
      secret: sensitive,
      custom: false,
      options: options?.map((o) => o.value),
    })),
    ...(stored?.fields ?? [])
      .filter((row) => !schema.some((f) => f.key === row.field_key))
      .map((row) => ({
        key: row.field_key,
        label: row.field_label,
        secret: row.is_sensitive === 1 || !!row.encrypted_value,
        custom: true,
      })),
  ];
}

const findField = (fields: Field[], name: string) =>
  fields.find((f) => f.key === name) ??
  fields.find((f) => f.label.toLowerCase() === name.trim().toLowerCase());

async function describe(stored: StoredCredential, notesOffset: number) {
  const { credential, envVars, totp } = stored;
  const type = credential.type as CredentialType;
  const project = credential.project_id ? await getProjectById(credential.project_id) : undefined;
  const secretValues = await secretsOf(stored);
  const fields = await Promise.all(
    fieldsOf(type, stored).map(async ({ key, label, secret, custom }) => {
      const row = stored.fields.find((f) => f.field_key === key);
      const value = row ? await readField(row) : "";
      return {
        key,
        label,
        secret,
        custom: custom || undefined,
        status: statusOf(value),
        value: secret || !value ? undefined : hideField(key, value, secretValues),
      };
    }),
  );
  const variables = await Promise.all(
    envVars.map(async (v) => ({
      name: v.var_key,
      status: statusOf(await decryptStored(v.encrypted_value, v.iv)),
    })),
  );
  const notes = hide(credential.notes ?? "", secretValues);
  const { has_notes, has_totp, ...summary } = summaryOf(
    credential,
    new Map(project && [[project.id, project.name]]),
  );
  return {
    ...summary,
    link: itemUrl(itemOf(credential)),
    fields,
    variables: type === "env_vars" ? variables : undefined,
    totp: totp
      ? { digits: totp.digits, period: totp.period_seconds, algorithm: totp.algorithm }
      : null,
    notes: notes.slice(notesOffset, notesOffset + NOTES_LENGTH),
    notes_length: notes.length,
    notes_next_offset:
      notesOffset + NOTES_LENGTH < notes.length ? notesOffset + NOTES_LENGTH : undefined,
    used_by: await credentialQueries.getCredentialUsage(credential.id),
    created_at: credential.created_at,
    updated_at: credential.updated_at,
  };
}

/** What stops working without the credential, such as "1 server (Web)". Empty when nothing uses it. */
function usageText(usage: credentialQueries.CredentialUsage): string {
  const names = (items: { name: string }[]) =>
    items
      .slice(0, 5)
      .map((i) => i.name)
      .join(", ") + (items.length > 5 ? `, and ${items.length - 5} more` : "");
  return [
    { items: usage.servers, one: "server" },
    { items: usage.connections, one: "database connection" },
    { items: usage.requests, one: "API request" },
    { items: usage.variables, one: "API variable" },
  ]
    .filter(({ items }) => items.length > 0)
    .map(({ items, one }) => `${plural(items.length, one)} (${names(items)})`)
    .join(", ");
}

// ─── Saving ─────────────────────────────────────────────────────────

/** A secret to fill in once the user agreed. */
interface SecretSlot {
  /** Key of the approval input */
  key: string;
  label: string;
  generated: boolean;
  stored: Status;
  fill: (value: string) => void;
}

interface SavePlan {
  stored: StoredCredential | null;
  type: CredentialType;
  name: string;
  /** Without the values of `secrets` */
  patch: CredentialPatch;
  secrets: SecretSlot[];
  /** Labels of secrets to delete */
  cleared: string[];
  /** Other things that change */
  changed: string[];
  passwordOptions: PasswordOptions;
}

function strings(args: ToolArgs, key: string): string[] {
  const list: unknown[] = args[key] ?? [];
  if (!list.every((v) => typeof v === "string" && v.trim())) {
    throw new Error(`${key} must be a list of names.`);
  }
  return [...new Set((list as string[]).map((v) => v.trim()))];
}

async function planMeta(args: ToolArgs, current: CredentialMeta | null, secretValues: string[]) {
  const meta: Partial<CredentialMeta> = {};
  if (args.name !== undefined || !current) {
    const name = args.name?.trim();
    if (!name) throw new Error("A credential needs a name.");
    meta.name = name;
  }
  if (args.project_id !== undefined) {
    if (args.project_id !== null && !(await getProjectById(args.project_id))) {
      throw new Error(
        `No project has the id ${args.project_id}. list_projects lists valid ids. Pass null for no project.`,
      );
    }
    meta.project_id = args.project_id;
  }
  if (args.environment !== undefined) meta.environment = args.environment ?? "none";
  if (args.tags !== undefined) {
    // The form separates tags with commas
    const tags = strings(args, "tags").flatMap((t) => t.split(",").map((part) => part.trim()));
    meta.tags = [...new Set(tags.filter(Boolean))];
  }
  if (args.expires_at !== undefined) {
    const date = args.expires_at;
    if (date !== null && dayjs(date).format("YYYY-MM-DD") !== date) {
      throw new Error("expires_at must be a date like 2025-12-31, or null for no expiry.");
    }
    meta.expires_at = date;
  }
  if (args.notes !== undefined) {
    meta.notes = unhide("notes", args.notes ?? "", current?.notes ?? "", secretValues) || null;
  }

  refuseSecret("name", meta.name ?? "", current?.name);
  refuseSecret("notes", meta.notes ?? "", current?.notes);
  for (const tag of meta.tags ?? []) refuseSecret("tags", tag, current?.tags.join());

  for (const key of Object.keys(meta) as (keyof CredentialMeta)[]) {
    if (current && JSON.stringify(meta[key]) === JSON.stringify(current[key])) delete meta[key];
  }
  return meta;
}

function planPasswordOptions(args: ToolArgs): PasswordOptions {
  const { exclude_ambiguous: excludeAmbiguous, ...options } = args.password_options ?? {};
  const result: PasswordOptions = { ...DEFAULT_PASSWORD_OPTIONS };
  for (const [key, value] of Object.entries({ ...options, excludeAmbiguous })) {
    if (value === undefined || value === null) continue;
    if (!(key in result)) throw new Error(`password_options has no ${key}.`);
    if (typeof value !== typeof DEFAULT_PASSWORD_OPTIONS[key as keyof PasswordOptions]) {
      throw new Error(`password_options.${key} has the wrong type.`);
    }
    Object.assign(result, { [key]: value });
  }
  if (!Number.isInteger(result.length) || result.length < 8 || result.length > 128) {
    throw new Error("password_options.length must be from 8 to 128.");
  }
  if (!result.uppercase && !result.lowercase && !result.numbers && !result.symbols) {
    throw new Error("password_options must leave at least one kind of character on.");
  }
  return result;
}

async function planSave(args: ToolArgs): Promise<SavePlan> {
  await requireUnlocked();
  const stored = args.id == null ? null : await findCredential(args.id);
  const type = (stored?.credential.type ?? args.type) as CredentialType | undefined;
  if (!type) throw new Error("A new credential needs a type.");
  if (args.type && args.type !== type) {
    throw new Error(`The type can't be changed. This credential is a ${type}.`);
  }
  const patch = emptyPatch();
  const secretValues = stored ? await secretsOf(stored) : [];
  patch.meta = await planMeta(args, stored && metaOf(stored.credential), secretValues);
  const fields = fieldsOf(type, stored);
  const secrets: SecretSlot[] = [];
  const cleared: string[] = [];
  const changed: string[] = stored ? Object.keys(patch.meta).map((k) => k.replace("_id", "")) : [];

  const storedField = (key: string) => stored?.fields.find((f) => f.field_key === key);
  const askField = async ({ key, label }: Pick<Field, "key" | "label">, generated: boolean) => {
    const row = storedField(key);
    secrets.push({
      key: `field:${key}`,
      label,
      generated,
      stored: row ? statusOf(await readField(row)) : "empty",
      fill: (value) => patch.fields.set(key, { label, sensitive: true, value }),
    });
  };
  const setPlain = ({ key, label }: Pick<Field, "key" | "label">, text: string | null) => {
    const current = storedField(key)?.plain_value ?? "";
    const value = text && unhide(`field ${label}`, text, current, secretValues, key);
    if ((value ?? "") === current) return;
    if (value) refuseSecret(`field ${label}`, value, current);
    patch.fields.set(key, value ? { label, sensitive: false, value } : null);
    if (stored) changed.push(label);
  };

  // Fields that aren't secret
  for (const [name, value] of Object.entries(args.fields ?? {})) {
    const field = findField(fields, name);
    if (!field) {
      const valid = fields.filter((f) => !f.secret).map((f) => f.key);
      throw new Error(
        `A ${type} has no field ${name}. ${valid.length > 0 ? `Its fields are: ${valid.join(", ")}.` : ""} Use custom_fields for others.`,
      );
    }
    if (field.secret) {
      throw new SecretError(
        `${field.key} is a secret, so don't pass its value. Name it in ask_for, and the approval card asks the user to type it. Use generate for a random one, or clear to empty it.`,
      );
    }
    if (value !== null && typeof value !== "string") {
      throw new Error(`The value of ${field.key} must be text or null.`);
    }
    if (value && field.options && !field.options.includes(value)) {
      throw new Error(`${field.key} must be one of: ${field.options.join(", ")}`);
    }
    setPlain(field, value);
  }

  // Custom fields
  for (const custom of args.custom_fields ?? []) {
    const { label: rawLabel, value, secret, generate, ...unknown } = custom ?? {};
    const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
    if (!label) throw new Error("Every custom field needs a label.");
    if (Object.keys(unknown).length > 0) {
      throw new Error("A custom field only takes label, value, secret, and generate.");
    }
    refuseSecret("label of a custom field", label);
    const existing = findField(fields, label);
    if (existing && !existing.custom) {
      throw new Error(`${label} is a normal field of this type. Use fields or ask_for.`);
    }
    const isSecret = secret || generate || existing?.secret;
    if (value != null && (isSecret || SECRET_LABEL.test(label))) {
      throw new SecretError(
        `The custom field ${label} is a secret, so don't pass its value. Use {"label": ..., "secret": true}, and the approval card asks the user to type it.`,
      );
    }
    if (!isSecret && (typeof value !== "string" || !value)) {
      throw new Error(`The custom field ${label} needs a value, or secret: true.`);
    }
    let field = existing;
    if (!field) {
      const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "field";
      let key = base;
      for (let n = 2; fields.some((f) => f.key === key); n++) key = `${base}_${n}`;
      field = { key, label, secret: !!isSecret, custom: true };
      fields.push(field);
    }
    if (isSecret) await askField(field, !!generate);
    else setPlain(field, value);
  }

  // Environment variables
  const varNames = new Map(stored?.envVars.map((v) => [v.id, v.var_key]));
  const findVar = (name: string) => [...varNames].find(([, key]) => key === name)?.[0];
  const newVarName = (name: string) => {
    if (!/^[A-Za-z_][\w.-]*$/.test(name)) {
      throw new SecretError(
        "Variable names can only have letters, digits, and _ . - characters. Pass only the name: the approval card asks the user for the value.",
      );
    }
    refuseSecret("name of a variable", name);
    return name;
  };
  for (const [from, to] of Object.entries(args.rename_variables ?? {})) {
    const id = findVar(from);
    if (!id) throw new Error(`There is no variable ${from}. get_credential lists the names.`);
    if (typeof to !== "string") throw new Error("rename_variables maps old names to new names.");
    if (to === from) continue;
    if (findVar(to)) throw new Error(`There is already a variable ${to}.`);
    varNames.set(id, newVarName(to));
    patch.envVars.set(id, { key: to });
    changed.push(`${from} (now ${to})`);
  }

  const notFound = (name: string) =>
    new Error(
      type === "env_vars"
        ? `There is no variable ${name}. get_credential lists the names.`
        : `A ${type} has no secret field with that name. Its secret fields are: ${
            fields.filter((f) => f.secret).map((f) => f.key).join(", ") || "none"
          }. Add others with custom_fields and secret: true.`,
    );
  const askSecret = async (name: string, generated: boolean) => {
    const field = findField(fields, name);
    if (field?.secret) return askField(field, generated);
    if (type !== "env_vars") throw notFound(name);
    const id = findVar(name) ?? crypto.randomUUID();
    const row = stored?.envVars.find((v) => v.id === id);
    if (!row) varNames.set(id, newVarName(name));
    secrets.push({
      key: `variable:${name}`,
      label: name,
      generated,
      stored: row ? statusOf(await decryptStored(row.encrypted_value, row.iv)) : "empty",
      fill: (value) => patch.envVars.set(id, { key: name, value }),
    });
  };
  for (const name of strings(args, "ask_for")) await askSecret(name, false);
  for (const name of strings(args, "generate")) await askSecret(name, true);

  for (const name of strings(args, "clear")) {
    const varId = findVar(name);
    const varRow = stored?.envVars.find((v) => v.id === varId);
    const field = findField(fields, name);
    const row = field && storedField(field.key);
    if (varId && varRow) {
      patch.envVars.set(varId, null);
      cleared.push(name);
      if ((await decryptStored(varRow.encrypted_value, varRow.iv)) !== null) continue;
    } else if (field && row) {
      patch.fields.set(
        field.key,
        field.custom || !field.secret
          ? null
          : { label: field.label, sensitive: true, value: "" },
      );
      cleared.push(field.label);
      const status = statusOf(await readField(row));
      if (status === "empty" && !field.custom) throw new Error(`${field.label} is already empty.`);
      if (status !== "unreadable") continue;
    } else {
      throw field ? new Error(`${field.label} is already empty.`) : notFound(name);
    }
    throw new Error(
      `${name} can't be decrypted now, so it's kept. The user can delete it in Credentials.`,
    );
  }

  if (args.totp === null) {
    if (!stored?.totp) throw new Error("There is no TOTP secret to remove.");
    patch.totp = null;
    cleared.push("TOTP secret");
  } else if (args.totp !== undefined) {
    const options = checkTotpOptions(args.totp);
    secrets.push({
      key: "totp",
      label: "TOTP secret (setup key or otpauth:// link)",
      generated: false,
      stored: stored?.totp
        ? statusOf(await decryptStored(stored.totp.encrypted_secret, stored.totp.iv))
        : "empty",
      fill: (value) => {
        patch.totp = parseTotp(value, options);
      },
    });
  }

  const keys = new Set(secrets.map((s) => s.key));
  const both = secrets.some((s) => cleared.includes(s.label));
  if (keys.size < secrets.length || both) {
    throw new Error("Name every secret only once in ask_for, generate, clear, and custom_fields.");
  }
  if (stored && changed.length + secrets.length + cleared.length === 0) {
    throw new Error("Nothing was changed: these values are already saved.");
  }
  return {
    stored,
    type,
    name: patch.meta.name ?? stored!.credential.name,
    patch,
    secrets,
    cleared,
    changed,
    passwordOptions: planPasswordOptions(args),
  };
}

type TotpOptions = Partial<Omit<TotpInput, "secret">>;

function checkTotpOptions(value: Record<string, unknown>): TotpOptions {
  const { digits, period, algorithm, ...other } = value;
  if (Object.keys(other).length > 0) {
    throw new SecretError(
      "totp only takes digits, period, and algorithm. Don't pass the secret: the approval card asks the user to type it.",
    );
  }
  const options = { digits, period, algorithm } as TotpOptions;
  checkTotp({ digits: 6, period: 30, algorithm: "SHA1", ...definedOnly(options) });
  return options;
}

const definedOnly = (options: TotpOptions): TotpOptions =>
  Object.fromEntries(Object.entries(options).filter(([, v]) => v != null));

function checkTotp({ digits, period, algorithm }: Omit<TotpInput, "secret">) {
  if (![6, 7, 8].includes(digits)) throw new Error("TOTP digits must be 6, 7, or 8.");
  if (!Number.isInteger(period) || period < 1 || period > 300) {
    throw new Error("The TOTP period must be from 1 to 300 seconds.");
  }
  if (!ALGORITHMS.includes(algorithm)) {
    throw new Error(`The TOTP algorithm must be one of: ${ALGORITHMS.join(", ")}`);
  }
}

/** Read what the user typed. The errors don't repeat it. */
function parseTotp(text: string, options: TotpOptions): TotpInput {
  const link = /^otpauth:\/\/(\w+)\/[^?]*\?(.*)$/i.exec(text.trim());
  if (link && link[1].toLowerCase() !== "totp") {
    throw new Error("That otpauth:// link isn't for TOTP codes.");
  }
  const params = new URLSearchParams(link?.[2]);
  const secret = (link ? (params.get("secret") ?? "") : text).replace(/[\s=-]/g, "").toUpperCase();
  if (!/^[A-Z2-7]{8,}$/.test(secret)) {
    throw new Error("The TOTP secret the user typed isn't valid. It has letters and the digits 2-7.");
  }
  const totp = {
    // The backend refuses keys under 16 bytes. HMAC pads keys with zeros, and "A" is
    // zero, so this gives the same codes.
    secret: secret.padEnd(26, "A"),
    digits: Number(params.get("digits") ?? options.digits ?? 6),
    period: Number(params.get("period") ?? options.period ?? 30),
    algorithm: (params.get("algorithm") ?? options.algorithm ?? "SHA1").toUpperCase(),
  };
  checkTotp(totp);
  return totp;
}

async function approveSave(args: ToolArgs): Promise<Approval | null> {
  const plan = await planSave(args);
  const { stored, name, secrets, cleared, changed } = plan;
  const typed = secrets.filter((s) => !s.generated);
  const generated = secrets.filter((s) => s.generated);
  const replaced = secrets.filter((s) => s.stored !== "empty");
  if (typed.length + replaced.length + cleared.length === 0) return null;

  const labels = (slots: SecretSlot[]) => slots.map((s) => s.label).join(", ");
  const usage =
    stored && replaced.length + cleared.length > 0
      ? usageText(await credentialQueries.getCredentialUsage(stored.credential.id))
      : "";
  const lines = [
    !stored && `Adds a ${CREDENTIAL_TYPE_LABELS[plan.type]} credential.`,
    cleared.length > 0 && `Deletes: ${cleared.join(", ")}.`,
    replaced.length > 0 && `Replaces what is saved now: ${labels(replaced)}.`,
    replaced.some((s) => s.stored === "unreadable") &&
      "Some of it can't be decrypted now, so replacing it can't be undone.",
    generated.length > 0 && `Fills in a new random password: ${labels(generated)}.`,
    changed.length > 0 && `Also changes: ${changed.join(", ")}.`,
    usage && `Used by ${usage}.`,
    typed.length > 0 && "What you type is encrypted. The assistant doesn't see it.",
  ];
  return {
    title: stored ? `Save changes to "${stored.credential.name}"?` : `Add "${name}"?`,
    description: lines.filter(Boolean).join(" "),
    confirmLabel: stored ? "Save changes" : "Add credential",
    destructive: replaced.length + cleared.length > 0,
    inputs: typed.map(({ key, label }) => ({ key, label, secret: true })),
  };
}

const saveCredential: ToolSpec["run"] = async (args, { inputs, signal }): Promise<ToolOutcome> => {
  const { stored, type, name, patch, secrets, cleared, changed, passwordOptions } =
    await planSave(args);
  for (const { key, label, generated, fill } of secrets) {
    const value = generated ? (await generatePassword(passwordOptions)).password : inputs[key];
    if (!value) throw new Error(`Nothing was typed for ${label}, so nothing was saved.`);
    fill(value);
  }
  signal.throwIfAborted();
  const id = await savePatch(stored, type, patch);
  const saved = (await readCredential(id))!;
  const applied = forgetValues(patch);
  const details = [...secrets.map((s) => s.label.split(" (")[0]), ...cleared, ...changed];
  const undo = stored
    ? () => undoPatch(stored, saved, applied)
    : async () => {
        await requireUnlocked();
        const current = await credentialQueries.getCredentialById(id);
        if (!current) throw new Error(`"${name}" was already deleted.`);
        if (current.updated_at !== saved.credential.updated_at) {
          throw new Error(`"${name}" was changed since then, so adding it can't be undone.`);
        }
        const usage = usageText(await credentialQueries.getCredentialUsage(id));
        if (usage) throw new Error(`"${name}" is now used by ${usage}, so it can't be removed.`);
        await credentialQueries.deleteCredential(id);
        emitDataChanged("credentials", id);
      };
  const generated = secrets.filter((s) => s.generated).map((s) => s.label);
  return {
    data: {
      id,
      name,
      link: itemUrl({ kind: "credential", id }),
      saved: details.length > 0 ? details : undefined,
      generated:
        generated.length > 0
          ? `New random password in: ${generated.join(", ")}. The user can see it in Credentials, or copy it with copy_credential_value.`
          : undefined,
    },
    change: {
      summary: stored
        ? `Changed credential "${name}": ${details.join(", ")}`
        : `Added credential "${name}"`,
      item: itemOf(saved.credential),
      undo: secrets.some((s) => s.stored === "unreadable") ? undefined : undo,
    },
  };
};

// ─── Tools ──────────────────────────────────────────────────────────

const text = (description: string) => ({ type: "string", description });
const names = (description: string) => ({ type: "array", items: { type: "string" }, description });
const id = text("Credential id from list_credentials");

const FIELD_HELP = TYPES.map((type) => {
  const fields = CREDENTIAL_FIELD_SCHEMAS[type].map(({ key, sensitive, options }) => {
    const values = options ? ` (${options.map((o) => o.value).join("|")})` : "";
    return `${key}${sensitive ? "*" : ""}${values}`;
  });
  return `${type}: ${fields.join(", ") || "only variables"}`;
}).join("; ");

export const credentialsTools: ToolModule = {
  name: "credentials",
  description:
    "The credential vault: logins, API keys, database and server passwords, email accounts, licenses, secure notes, and .env variables. Use it to find, add, change, or delete them, to check expiry, to copy a password, TOTP code, or .env for the user, and to lock the vault. Secret values are never shown to you.",
  tools: [
    {
      name: "list_credentials",
      description:
        "Search credentials, without secrets. Works while the vault is locked. Sorted by last change, or by expiry with expires_within_days.",
      properties: {
        query: text("Words in the name, username, URL, service, or tags"),
        type: { type: "string", enum: TYPES },
        project_id: text('Project id, or "none" for credentials without a project'),
        environment: { type: "string", enum: ENVIRONMENTS },
        tags: names("Only credentials with all of these tags"),
        expires_within_days: {
          type: "integer",
          description: "Expires within this many days or already expired. -1 for only expired ones.",
        },
        limit: { type: "integer", description: "1 to 200, 50 by default" },
        offset: { type: "integer", description: "How many to skip" },
      },
      busy: "Searching credentials",
      run: async (args) => {
        const { type, project_id, environment, expires_within_days: within } = args;
        const limit = args.limit ?? 50;
        const offset = args.offset ?? 0;
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw new Error("limit must be from 1 to 200.");
        }
        if (!Number.isInteger(offset) || offset < 0) throw new Error("offset must be 0 or more.");
        const [all, projects] = await Promise.all([
          credentialQueries.getAllCredentials(),
          getProjects(),
        ]);
        if (project_id && project_id !== "none" && !projects.some((p) => p.id === project_id)) {
          throw new Error(`No project has the id ${project_id}. list_projects lists valid ids.`);
        }
        const projectNames = new Map(projects.map((p) => [p.id, p.name]));
        const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean) as string[];
        const wanted = strings(args, "tags").map((t) => t.toLowerCase());
        const found = all.filter((c) => {
          const tags = metaOf(c).tags.map((t) => t.toLowerCase());
          const shown = summaryOf(c, projectNames);
          const haystack = [c.name, shown.username, shown.url, shown.service_name, ...tags]
            .join("\n")
            .toLowerCase();
          return (
            words.every((w) => haystack.includes(w)) &&
            wanted.every((t) => tags.includes(t)) &&
            (!type || c.type === type) &&
            (!environment || (c.environment ?? "none") === environment) &&
            (!project_id || (c.project_id ?? "none") === project_id) &&
            (within == null || (!!c.expires_at && daysLeft(c.expires_at) <= within))
          );
        });
        found.sort((a, b) =>
          within == null
            ? b.updated_at.localeCompare(a.updated_at)
            : a.expires_at!.localeCompare(b.expires_at!),
        );
        const next = offset + limit;
        return {
          data: {
            total: found.length,
            next_offset: next < found.length ? next : undefined,
            credentials: found.slice(offset, next).map((c) => summaryOf(c, projectNames)),
          },
        };
      },
    },
    {
      name: "get_credential",
      description:
        "One credential: its fields and variable names with whether they are set, empty, or unreadable (saved with another key), TOTP settings, expiry, notes, and the servers, databases, and API requests that use it. Secret values are left out, and secrets in notes and URLs show as (set). Keep (set) when you save such text, and the hidden value stays.",
      properties: {
        id,
        notes_offset: { type: "integer", description: "Where to start in long notes" },
      },
      required: ["id"],
      busy: "Reading a credential",
      run: async (args) => {
        await requireUnlocked();
        const offset = args.notes_offset ?? 0;
        if (!Number.isInteger(offset) || offset < 0) {
          throw new Error("notes_offset must be 0 or more.");
        }
        return { data: await describe(await findCredential(args.id), offset) };
      },
    },
    {
      name: "save_credential",
      description:
        "Add a credential (without id) or change one (with id). Only what you pass is changed. Never pass a password, key, token, or other secret in any argument, even when the user typed it in the chat: name it in ask_for, and the approval card asks the user to type it there.",
      properties: {
        id: text("Credential to change. Leave out to add one."),
        type: { type: "string", enum: TYPES, description: "Needed for a new one, fixed afterwards" },
        name: text("Name"),
        project_id: text("Project id, or null for none"),
        environment: { type: "string", enum: ENVIRONMENTS },
        tags: names("All tags. Replaces the current ones."),
        expires_at: text("YYYY-MM-DD, or null for no expiry"),
        notes: text("All notes, or null for none. Not encrypted, so never put secrets in them."),
        fields: {
          type: "object",
          description: `Values of fields that aren't secret, by key. Null empties one. Fields by type (* is secret, so it goes in ask_for or generate): ${FIELD_HELP}`,
        },
        custom_fields: {
          type: "array",
          description:
            "Extra fields to add, or to change when the label exists. Give a value, or secret: true to let the user type it, or generate: true for a random password.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string" },
              secret: { type: "boolean" },
              generate: { type: "boolean" },
            },
            required: ["label"],
          },
        },
        ask_for: names(
          "Secret fields the user types in the approval card. For env_vars: names of variables to add or change.",
        ),
        generate: names("Secret fields or variables to fill with a new random password"),
        password_options: {
          type: "object",
          description: "For generate",
          properties: {
            length: { type: "integer", description: "8 to 128, 20 by default" },
            uppercase: { type: "boolean" },
            lowercase: { type: "boolean" },
            numbers: { type: "boolean" },
            symbols: { type: "boolean" },
            exclude_ambiguous: { type: "boolean" },
          },
        },
        clear: names("Secret fields to empty, and custom fields or variables to delete"),
        rename_variables: {
          type: "object",
          description: "Old variable names with their new names. Use the new names in ask_for.",
        },
        totp: {
          type: "object",
          description:
            "Pass {} to add or replace the TOTP secret, which the user types in the approval card. Null removes it.",
          properties: {
            digits: { type: "integer", description: "6 by default" },
            period: { type: "integer", description: "Seconds, 30 by default" },
            algorithm: { type: "string", enum: ALGORITHMS },
          },
        },
      },
      busy: "Saving a credential",
      approval: approveSave,
      run: saveCredential,
    },
    {
      name: "delete_credential",
      description: "Delete a credential with all its secrets. This can't be undone.",
      properties: { id },
      required: ["id"],
      busy: "Deleting a credential",
      approval: async (args) => {
        await requireUnlocked();
        const { credential, fields, envVars, totp } = await findCredential(args.id);
        const usage = usageText(await credentialQueries.getCredentialUsage(credential.id));
        const contents = [
          fields.length > 0 && plural(fields.length, "field"),
          envVars.length > 0 && plural(envVars.length, "variable"),
          totp && "its TOTP secret",
        ].filter(Boolean);
        return {
          title: `Delete "${credential.name}"?`,
          description: [
            `This deletes the credential${contents.length > 0 ? ` with ${contents.join(", ")}` : ""}.`,
            usage ? `These use it and will stop working: ${usage}.` : "Nothing in Badami uses it.",
            "You can't undo this.",
          ].join(" "),
          confirmLabel: "Delete credential",
          destructive: true,
        };
      },
      run: async (args) => {
        await requireUnlocked();
        const { credential } = await findCredential(args.id);
        await credentialQueries.deleteCredential(credential.id);
        emitDataChanged("credentials", credential.id);
        return {
          data: { deleted: credential.id },
          change: { summary: `Deleted credential "${credential.name}"` },
        };
      },
    },
    {
      name: "copy_credential_value",
      description:
        "Copy a value to the user's clipboard, which is cleared after 30 seconds. You don't get to see the value.",
      properties: {
        id,
        what: { type: "string", enum: ["field", "variable", "totp_code", "env_file"] },
        name: text("Field key or variable name, when copying one of those"),
      },
      required: ["id", "what"],
      busy: "Copying to the clipboard",
      run: async (args, { signal }) => {
        await requireUnlocked();
        const stored = await findCredential(args.id);
        const { credential, envVars, totp } = stored;
        const type = credential.type as CredentialType;
        let label: string;
        let value: string | null;
        let expiresIn: number | undefined;
        if (args.what === "totp_code") {
          if (!totp) throw new Error("This credential has no TOTP secret.");
          const current = await generateTotpCode({
            encryptedSecret: totp.encrypted_secret,
            iv: totp.iv,
            digits: totp.digits ?? 6,
            period: totp.period_seconds ?? 30,
            algorithm: totp.algorithm ?? "SHA1",
          });
          label = "TOTP code";
          value = current.code;
          expiresIn = current.remaining_seconds;
        } else if (args.what === "env_file") {
          if (envVars.length === 0) throw new Error("This credential has no variables.");
          label = ".env variables";
          value = await envFileText(envVars);
        } else if (args.what === "variable") {
          const row = envVars.find((v) => v.var_key === args.name);
          if (!row) {
            throw new Error("There is no variable with that name. get_credential lists the names.");
          }
          label = row.var_key;
          value = await decryptStored(row.encrypted_value, row.iv);
        } else {
          const field = findField(fieldsOf(type, stored), args.name ?? "");
          if (!field) {
            throw new Error("There is no field with that name. get_credential lists the fields.");
          }
          label = field.label;
          value = await resolveCredentialField(credential.id, field.key);
        }
        if (value === null) throw new Error(`${label} can't be decrypted on this computer.`);
        if (!value) throw new Error(`${label} is empty.`);
        signal.throwIfAborted();
        await copyText(value);
        return {
          data: { copied: label, cleared_after_seconds: 30, code_expires_in_seconds: expiresIn },
          change: {
            summary: `Copied ${label} of "${credential.name}". The clipboard is cleared in 30 seconds.`,
            item: itemOf(credential),
          },
        };
      },
    },
    {
      name: "get_vault_status",
      description:
        "Whether the vault is locked, has a master password, and has secrets that can't be decrypted.",
      properties: {},
      busy: "Checking the vault",
      run: async () => {
        const { vaultStatus, vaultError, vaultConfig, unreadableCount } = await openedVault();
        return {
          data: {
            status: vaultStatus,
            error: vaultStatus === "error" ? errorText(vaultError) : undefined,
            has_master_password: vaultConfig?.has_master_password === 1,
            auto_lock_minutes:
              vaultConfig?.has_master_password === 1 ? vaultConfig.auto_lock_minutes : undefined,
            unreadable_secrets: vaultStatus === "unlocked" ? unreadableCount : undefined,
          },
        };
      },
    },
    {
      name: "lock_vault",
      description: "Lock the vault now. Only the user can unlock it, with the master password.",
      properties: {},
      busy: "Locking the vault",
      run: async () => {
        const { vaultStatus, vaultConfig, lockVault } = await openedVault();
        if (vaultStatus === "locked") return { data: { status: "locked", note: "It was locked already." } };
        await requireUnlocked();
        if (vaultConfig?.has_master_password !== 1) {
          throw new Error(
            "The vault has no master password, so it can't be locked. The user can set one in Settings > Vault.",
          );
        }
        await lockVault();
        if (useCredentialStore.getState().vaultStatus !== "locked") {
          throw new Error("Couldn't lock the vault.");
        }
        return { data: { status: "locked" }, change: { summary: "Locked the vault" } };
      },
    },
    {
      name: "show_vault_unlock",
      description:
        "Open Credentials, where the user unlocks the vault or fixes why it didn't open. You can't unlock it yourself.",
      properties: {},
      busy: "Opening Credentials",
      run: async () => {
        openTarget("/credentials");
        const { vaultStatus } = await openedVault();
        return { data: { opened: "Credentials", vault: vaultStatus } };
      },
    },
  ],
};
