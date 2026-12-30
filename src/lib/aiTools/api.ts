import { v4 as uuidv4 } from "uuid";
import * as apiQueries from "@/db/queries/api";
import type { ApiVariable, OwnedVariable, RequestPatch, VariableOwner } from "@/db/queries/api";
import { getCredentialById, getFieldsByCredential } from "@/db/queries/credentials";
import { getProjectById } from "@/db/queries/projects";
import { parseBodyType } from "@/lib/apiRequest";
import { isSecretValue, MASK, maskRequest, maskText } from "@/lib/apiSecrets";
import { activeEnvironment, cancelRequest } from "@/lib/apiSend";
import { flushAutosave } from "@/lib/autosave";
import { generateCurl } from "@/lib/curlExporter";
import { emitDataChanged } from "@/lib/dataEvents";
import { currentRequest, findRequest, requestSaveKey, sendOptionsOf } from "@/stores/apiStore";
import type { ApiRequestRow } from "@/types/db";
import {
  ASK,
  EMPTY_REQUEST,
  REQUEST_PROPERTIES,
  requestInputs,
  requestPatch,
  SECRET_NOTE,
  typedInput,
} from "./apiRequestArgs";
import { approveSend, getResponse, send } from "./apiSending";
import {
  allRequests,
  describeOptions,
  describeRequest,
  findCollection,
  findEnvironment,
  findFolder,
  getRequest,
  loadSecrets,
  nextOffset,
  PAGE,
  pageOfText,
  plural,
  readName,
  readPage,
  refresh,
  requestItem,
  type Secrets,
  store,
  TEXT_PAGE,
} from "./apiShared";
import { askNewTarget } from "./apiTargets";
import {
  SecretError,
  type Approval,
  type ApprovalInput,
  type ToolArgs,
  type ToolContext,
  type ToolModule,
  type ToolOutcome,
  type ToolSpec,
} from "./types";

/** Why an undo was refused */
const CHANGED = "It was changed since, so undoing would overwrite that.";

// ─── Writing ─────────────────────────────────────────────────────────

/**
 * Change a request where its tab shows it, and save it with the edits that wait
 * there. Resolves to the request right after the change, without later edits.
 */
async function editAndSave(id: string, patch: RequestPatch): Promise<ApiRequestRow> {
  const { setBodyType, setAuthType, editRequest } = store();
  const current = getRequest(id);
  // These keep the body and the auth settings of the type it had.
  if (patch.body_type && patch.body_type !== parseBodyType(current.body_type)) {
    setBodyType(id, patch.body_type as Parameters<typeof setBodyType>[1]);
  }
  if (patch.auth_type && patch.auth_type !== current.auth_type) {
    setAuthType(id, patch.auth_type as Parameters<typeof setAuthType>[1]);
  }
  editRequest(id, patch);
  const after = getRequest(id);
  await flushAutosave(requestSaveKey(id));
  const draft = store().drafts[id];
  const unsaved = (Object.keys(patch) as (keyof RequestPatch)[]).some(
    (key) => draft && key in draft && draft[key] === patch[key],
  );
  if (unsaved) {
    throw new Error("The change is shown in the request, but it couldn't be saved yet.");
  }
  return after;
}

const changedKeys = <T extends object>(before: T, after: T) =>
  (Object.keys(after) as (keyof T)[]).filter(
    (key) => key !== "updated_at" && before[key] !== after[key],
  );

function pick<T extends object>(row: T, keys: (keyof T)[]): Partial<T> {
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as Partial<T>;
}

const nothingChanged = () => new Error("Nothing was changed: it already is like that.");

/** What a collection holds, to see later whether it changed. */
async function snapshot(collectionId: string): Promise<string> {
  const { collections, folders, environments, requests } = store();
  const variables = await apiQueries.getAllVariables();
  const rows = [
    collections.find((c) => c.id === collectionId),
    ...(folders[collectionId] ?? []),
    ...(environments[collectionId] ?? []),
    ...(requests[collectionId] ?? []).map((r) => currentRequest(r.id)),
    ...variables.filter((v) => v.collection_id === collectionId),
  ];
  return JSON.stringify(rows, (key, value) => (key === "updated_at" ? undefined : value));
}

async function createdCollection(id: string, summary: string): Promise<ToolOutcome["change"]> {
  const created = await snapshot(id);
  return {
    summary,
    undo: async () => {
      await refresh();
      if ((await snapshot(id)) !== created) throw new Error(CHANGED);
      await store().deleteCollection(id);
    },
  };
}

function createdRequest(id: string, summary: string): ToolOutcome["change"] {
  const created = getRequest(id);
  return {
    summary,
    item: requestItem(created),
    undo: async () => {
      await refresh();
      if (changedKeys(created, getRequest(id)).length > 0) throw new Error(CHANGED);
      await store().deleteRequest(id);
    },
  };
}

async function saveCollection(args: ToolArgs): Promise<ToolOutcome> {
  await refresh();
  const patch: { name?: string; description?: string | null; project_id?: string | null } = {};
  if (args.name !== undefined) patch.name = readName(args.name);
  if (args.description !== undefined) patch.description = args.description || null;
  if (args.project_id !== undefined) {
    patch.project_id = args.project_id || null;
    if (patch.project_id && !(await getProjectById(patch.project_id))) {
      throw new Error(`No project has the id "${patch.project_id}". List the projects for their ids.`);
    }
  }

  if (!args.id) {
    const name = readName(args.name);
    const id = await store().createCollection({ project_id: null, ...patch, name });
    return { data: { id }, change: await createdCollection(id, `Created API collection "${name}"`) };
  }

  const before = findCollection(args.id);
  const after = { ...before, ...patch };
  const keys = changedKeys(before, after);
  if (keys.length === 0) throw nothingChanged();
  await store().updateCollection(before.id, patch);
  return {
    data: { id: before.id },
    change: {
      summary: `Updated API collection "${after.name}"`,
      undo: async () => {
        await refresh();
        const now = findCollection(before.id);
        if (keys.some((key) => now[key] !== after[key])) throw new Error(CHANGED);
        await store().updateCollection(before.id, pick(before, keys));
      },
    },
  };
}

async function saveFolder(args: ToolArgs): Promise<ToolOutcome> {
  await refresh();
  const name = readName(args.name);
  if (args.id) {
    const folder = findFolder(args.id);
    if (args.collection_id && args.collection_id !== folder.collection_id) {
      throw new Error("A folder can't move to another collection.");
    }
    if (folder.name === name) throw nothingChanged();
    await store().renameFolder(folder, name);
    return {
      data: { id: folder.id },
      change: {
        summary: `Renamed API folder "${folder.name}" to "${name}"`,
        undo: async () => {
          await refresh();
          const now = findFolder(folder.id);
          if (now.name !== name) throw new Error(CHANGED);
          await store().renameFolder(now, folder.name);
        },
      },
    };
  }

  if (!args.collection_id) throw new Error("A new folder needs a collection_id.");
  const collection = findCollection(args.collection_id);
  const id = await store().createFolder(collection.id, name);
  return {
    data: { id },
    change: {
      summary: `Created folder "${name}" in "${collection.name}"`,
      undo: async () => {
        await refresh();
        const now = findFolder(id);
        const used = store().requests[collection.id]?.some((r) => r.folder_id === id);
        if (now.name !== name || used) throw new Error(CHANGED);
        await store().deleteFolder(now);
      },
    },
  };
}

function checkFolder(folderId: string | null, collectionId: string) {
  if (folderId && findFolder(folderId).collection_id !== collectionId) {
    throw new Error("That folder is in another collection. A request can only move within its own.");
  }
}

/** The addresses the user agreed to, by the call they were asked for */
const agreed = new WeakMap<ToolContext, string | undefined>();

function checkAgreed(ctx: ToolContext, target: Approval | null) {
  if (target && agreed.get(ctx) !== target.code) {
    throw new Error("Something was changed after the user was asked, so this wasn't saved. Try again.");
  }
}

/** One card for a new address and for the secrets to type */
function withInputs(target: Approval | null, inputs: ApprovalInput[], form: Approval): Approval | null {
  if (inputs.length === 0) return target;
  return { ...(target ?? form), inputs };
}

/** Before the user has typed them, secrets are shown as set. */
const placeholders = (inputs: ApprovalInput[]) =>
  Object.fromEntries(inputs.map(({ key }) => [key, MASK]));

function newTargetOfRequest(before: ApiRequestRow, patch: RequestPatch, secrets: Secrets) {
  const environmentId = activeEnvironment(before.collection_id)?.id ?? null;
  return askNewTarget([{ before, after: { ...before, ...patch } }], [environmentId], secrets);
}

async function approveRequest(args: ToolArgs, ctx: ToolContext): Promise<Approval | null> {
  const inputs = requestInputs(args);
  if (!args.id && inputs.length === 0) return null;
  await refresh();
  let name = args.name ?? "the new request";
  let target: Approval | null = null;
  if (args.id) {
    const secrets = await loadSecrets();
    const before = getRequest(args.id);
    const { patch } = requestPatch(args, before, placeholders(inputs), secrets.values);
    target = newTargetOfRequest(before, patch, secrets);
    name = before.name;
  }
  agreed.set(ctx, target?.code);
  return withInputs(target, inputs, {
    title: `Enter the secrets of "${name}"`,
    description: "They are saved in the request. The assistant doesn't see them.",
    confirmLabel: "Save request",
  });
}

async function saveRequest(args: ToolArgs, ctx: ToolContext): Promise<ToolOutcome> {
  await refresh();
  const secrets = await loadSecrets();
  const { values: known } = secrets;
  const before = args.id ? getRequest(args.id) : EMPTY_REQUEST;
  const { patch, options, warnings } = requestPatch(args, before, ctx.inputs, known);
  if (args.id) checkAgreed(ctx, newTargetOfRequest(before, patch, secrets));
  if (args.description !== undefined) patch.description = args.description || null;
  if (args.name !== undefined) patch.name = readName(args.name);
  const notes = warnings.length > 0 ? { not_imported: warnings } : {};

  if (!args.id) {
    if (!args.collection_id) throw new Error("A new request needs a collection_id.");
    const collection = findCollection(args.collection_id);
    const folder_id = args.folder_id || null;
    checkFolder(folder_id, collection.id);
    const name = patch.name ?? `${patch.method ?? "GET"} ${maskText(patch.url ?? "", known)}`.trim().slice(0, 60);
    const id = await store().createRequest({
      ...patch,
      folder_id,
      collection_id: collection.id,
      name,
    });
    if (Object.keys(options).length > 0) store().setSendOptions(id, options);
    return {
      data: { id, ...notes },
      change: createdRequest(id, `Created request "${name}" in "${collection.name}"`),
    };
  }

  if (args.collection_id && args.collection_id !== before.collection_id) {
    throw new Error("A request can't move to another collection. Create it there instead.");
  }
  if (args.folder_id !== undefined) {
    patch.folder_id = args.folder_id || null;
    checkFolder(patch.folder_id ?? null, before.collection_id);
  }
  const wanted = { ...before, ...patch };
  const oldOptions = sendOptionsOf(store(), before.id);
  const newOptions = { ...oldOptions, ...options };
  const optionKeys = changedKeys(oldOptions, newOptions);
  const patched = changedKeys(before, wanted);
  if (patched.length === 0 && optionKeys.length === 0) throw nothingChanged();

  if (optionKeys.length > 0) store().setSendOptions(before.id, options);
  const after =
    patched.length > 0
      ? await editAndSave(before.id, pick(wanted, patched) as RequestPatch)
      : before;
  // More than was asked: changing a type can bring back the body it had before.
  const keys = changedKeys(before, after);
  return {
    data: { id: before.id, ...notes },
    change: {
      summary: `Updated request "${after.name}"`,
      item: requestItem(after),
      undo: async () => {
        await refresh();
        const now = getRequest(before.id);
        const nowOptions = sendOptionsOf(store(), before.id);
        if (
          keys.some((key) => now[key] !== after[key]) ||
          optionKeys.some((key) => nowOptions[key] !== newOptions[key])
        ) {
          throw new Error(CHANGED);
        }
        checkFolder(keys.includes("folder_id") ? before.folder_id : null, before.collection_id);
        if (keys.length > 0) await editAndSave(before.id, pick(before, keys) as RequestPatch);
        store().setSendOptions(before.id, pick(oldOptions, optionKeys));
      },
    },
  };
}

async function duplicateItem({ kind, id }: ToolArgs): Promise<ToolOutcome> {
  await refresh();
  if (kind === "collection") {
    const { name } = findCollection(id);
    const copyId = await store().duplicateCollection(id);
    return {
      data: { id: copyId },
      change: await createdCollection(copyId, `Duplicated API collection "${name}"`),
    };
  }
  const { name } = getRequest(id);
  const copyId = await store().duplicateRequest(id);
  return { data: { id: copyId }, change: createdRequest(copyId, `Duplicated request "${name}"`) };
}

async function saveEnvironment(args: ToolArgs): Promise<ToolOutcome> {
  await refresh();
  const before = args.id ? { ...findEnvironment(args.id) } : null;
  const collectionId = before?.collection_id ?? args.collection_id;
  if (!collectionId) throw new Error("A new environment needs a collection_id.");
  const collection = findCollection(collectionId);
  if (before && args.collection_id && args.collection_id !== collectionId) {
    throw new Error("An environment can't move to another collection.");
  }
  const name = before && args.name === undefined ? before.name : readName(args.name);
  const wasActive = activeEnvironment(collectionId)?.id ?? null;
  const active = args.active ?? before?.is_active === 1;
  if (before && name === before.name && active === (before.is_active === 1)) throw nothingChanged();

  const id = before?.id ?? (await store().createEnvironment(collectionId, name));
  if (before && name !== before.name) await store().renameEnvironment(before, name);
  const nowActive = active ? id : wasActive === id ? null : wasActive;
  if (nowActive !== wasActive) await store().setActiveEnvironment(collectionId, nowActive);

  const use = nowActive !== wasActive && (active ? `Switched to ` : `Stopped using `);
  return {
    data: { id, active },
    change: {
      summary: !before
        ? `Created environment "${name}" in "${collection.name}"${active ? " and switched to it" : ""}`
        : name === before.name
          ? `${use}environment "${name}" in "${collection.name}"`
          : `Renamed environment "${before.name}" to "${name}"`,
      undo: async () => {
        await refresh();
        const now = findEnvironment(id);
        const switched = nowActive !== wasActive;
        const filled =
          !before && (await apiQueries.getEnvVariablesByEnvironment(id)).length > 0;
        if (
          now.name !== name ||
          filled ||
          (switched && (activeEnvironment(collectionId)?.id ?? null) !== nowActive)
        ) {
          throw new Error(CHANGED);
        }
        if (switched) {
          if (wasActive) findEnvironment(wasActive);
          await store().setActiveEnvironment(collectionId, wasActive);
        }
        if (!before) await store().deleteEnvironment(now);
        else if (name !== before.name) await store().renameEnvironment(now, before.name);
      },
    },
  };
}

// ─── Variables ───────────────────────────────────────────────────────

function readOwner(args: ToolArgs): VariableOwner & { name: string; collectionId: string } {
  if (!!args.collection_id === !!args.environment_id) {
    throw new Error("Pass either collection_id or environment_id.");
  }
  if (args.environment_id) {
    const { id, name, collection_id } = findEnvironment(args.environment_id);
    return { kind: "environment", id, name, collectionId: collection_id };
  }
  const { id, name } = findCollection(args.collection_id);
  return { kind: "collection", id, name, collectionId: id };
}

const ownedBy = (owner: VariableOwner) => (v: OwnedVariable) =>
  owner.kind === "environment"
    ? v.environment_id === owner.id
    : !v.environment_id && v.collection_id === owner.id;

async function listVariables(args: ToolArgs): Promise<ToolOutcome> {
  await refresh();
  const owner = readOwner(args);
  const { limit, offset } = readPage(args);
  const { variables, isSecret, values: known } = await loadSecrets();
  const rows = variables.filter(ownedBy(owner));
  const shown = rows.slice(offset, offset + limit);
  return {
    data: {
      owner: { kind: owner.kind, id: owner.id, name: owner.name },
      total: rows.length,
      ...nextOffset(offset, shown.length, rows.length),
      variables: shown.map((v) => ({
        id: v.id,
        name: v.var_key,
        value:
          v.credential_field || (v.plain_value && isSecret(v))
            ? MASK
            : maskText(v.plain_value ?? "", known),
        secret: isSecret(v),
        ...(v.credential_field && {
          linked_credential: v.credential_id ? true : "deleted",
        }),
        ...(v.enabled !== 1 && { enabled: false }),
      })),
    },
  };
}

function variableInputs(args: ToolArgs): ApprovalInput[] {
  return (args.variables as ToolArgs[]).flatMap((v, i) =>
    v?.value === ASK
      ? [{ key: `variables.${i}`, label: String(v.new_name ?? v.name ?? "Value"), secret: true }]
      : [],
  );
}

async function linkedCredential(item: ToolArgs) {
  const { credential_id, credential_field } = item;
  if (typeof credential_id !== "string" || typeof credential_field !== "string") {
    throw new Error("Linking a credential needs both credential_id and credential_field.");
  }
  const credential = await getCredentialById(credential_id);
  if (!credential) throw new Error(`No credential has the id "${credential_id}".`);
  const fields = (await getFieldsByCredential(credential_id)).map((f) => f.field_key);
  if (!fields.includes(credential_field)) {
    throw new Error(
      `"${credential.name}" has no field "${credential_field}". It has: ${fields.join(", ") || "none"}.`,
    );
  }
  return { plain_value: null, credential_id, credential_field };
}

async function nextVariable(
  item: ToolArgs,
  index: number,
  rows: OwnedVariable[],
  secrets: Secrets,
  inputs: Record<string, string>,
): Promise<{ before?: OwnedVariable; after: ApiVariable }> {
  for (const [field, type] of [
    ["id", "string"], ["name", "string"], ["new_name", "string"],
    ["secret", "boolean"], ["enabled", "boolean"],
  ]) {
    if (item[field] !== undefined && typeof item[field] !== type) {
      throw new Error(`${field} of a variable must be of type ${type}.`);
    }
  }
  const matches = rows.filter((v) => (item.id ? v.id === item.id : v.var_key === item.name));
  if (matches.length > 1) {
    throw new Error(`There are ${matches.length} variables named "${item.name}". Pass the id instead.`);
  }
  const before = matches[0];
  if (item.id && !before) {
    throw new Error(`No variable has the id "${item.id}". list_api_variables shows the ids.`);
  }
  const name = readName(item.new_name ?? before?.var_key ?? item.name);
  if (/[{}]/.test(name)) throw new Error("The name of a variable can't have braces.");
  if (rows.some((v) => v !== before && v.var_key === name)) {
    throw new Error(`There already is a variable named "${name}".`);
  }

  const after: ApiVariable = {
    id: before?.id ?? uuidv4(),
    var_key: name,
    plain_value: before ? before.plain_value : "",
    credential_id: before?.credential_id ?? null,
    credential_field: before?.credential_field ?? null,
    is_secret: item.secret === undefined ? (before?.is_secret ?? 0) : item.secret ? 1 : 0,
    enabled: item.enabled === undefined ? (before?.enabled ?? 1) : item.enabled ? 1 : 0,
  };
  const linking = item.credential_id !== undefined || item.credential_field !== undefined;
  if (linking && item.value !== undefined) throw new Error("Pass either value or a credential.");
  if (linking) return { before, after: { ...after, ...(await linkedCredential(item)) } };

  if (item.value === undefined || (before && item.value === MASK)) {
    // Without this, renaming or unmarking a secret would show its value.
    if (before?.plain_value && secrets.isSecret(before)) {
      if (item.secret === false) {
        throw new Error(`"${name}" has a secret value, so only the user can unmark it. Set a new value instead.`);
      }
      if (name !== before.var_key) after.is_secret = 1;
    }
    return { before, after };
  }

  after.credential_id = null;
  after.credential_field = null;
  if (item.value === ASK) {
    after.plain_value = typedInput(inputs, `variables.${index}`);
    after.is_secret = 1;
    return { before, after };
  }
  const value = item.value ?? "";
  if (typeof value !== "string") throw new Error("value of a variable must be of type string.");
  if (value.includes(MASK)) {
    throw new Error(`${MASK} stands for a hidden value. Leave out value to keep it.`);
  }
  if (value && (after.is_secret === 1 || isSecretValue(name, value))) {
    throw new SecretError(`The value of "${name}" is a secret. Use "${ASK}" to let the user type it.`);
  }
  after.plain_value = value;
  return { before, after };
}

const VARIABLE_FIELDS = [
  "var_key",
  "plain_value",
  "credential_id",
  "credential_field",
  "is_secret",
  "enabled",
] as const;
const sameVariable = (a: ApiVariable, b: ApiVariable) =>
  VARIABLE_FIELDS.every((field) => a[field] === b[field]);

async function planVariables(args: ToolArgs, inputs: Record<string, string>) {
  await refresh();
  const { kind, id, name, collectionId } = readOwner(args);
  const owner: VariableOwner = { kind, id };
  const secrets = await loadSecrets();
  const rows = secrets.variables.filter(ownedBy(owner));
  if (args.variables.length === 0) throw new Error("variables is empty.");

  const changes: Awaited<ReturnType<typeof nextVariable>>[] = [];
  for (const [i, item] of (args.variables as ToolArgs[]).entries()) {
    const change = await nextVariable(item ?? {}, i, rows, secrets, inputs);
    if (changes.some((c) => c.after.id === change.after.id || c.after.var_key === change.after.var_key)) {
      throw new Error(`"${change.after.var_key}" is in the list twice.`);
    }
    if (!change.before || !sameVariable(change.before, change.after)) changes.push(change);
  }
  if (changes.length === 0) throw nothingChanged();

  const changed = new Map(changes.map((c) => [c.after.id, c.after]));
  const place = {
    collection_id: collectionId,
    environment_id: kind === "environment" ? id : null,
  };
  const variablesAfter = [
    ...secrets.variables.map((v) => (changed.has(v.id) ? { ...changed.get(v.id)!, ...place } : v)),
    ...changes.filter((c) => !c.before).map((c) => ({ ...c.after, ...place })),
  ];
  const { environments, requests } = store();
  const target = askNewTarget(
    (requests[collectionId] ?? []).map((r) => {
      const request = getRequest(r.id);
      return { before: request, after: request };
    }),
    kind === "environment" ? [id] : [null, ...(environments[collectionId] ?? []).map((e) => e.id)],
    secrets,
    variablesAfter,
  );
  return { owner, name, changes, target };
}

async function approveVariables(args: ToolArgs, ctx: ToolContext): Promise<Approval | null> {
  const inputs = variableInputs(args);
  const { name, target } = await planVariables(args, placeholders(inputs));
  agreed.set(ctx, target?.code);
  return withInputs(target, inputs, {
    title: `Enter the ${inputs.length === 1 ? "value" : "values"} for "${name}"`,
    description: "They are saved as secret variables. The assistant doesn't see them.",
    confirmLabel: "Save variables",
  });
}

async function saveVariables(args: ToolArgs, ctx: ToolContext): Promise<ToolOutcome> {
  const { owner, name, changes, target } = await planVariables(args, ctx.inputs);
  checkAgreed(ctx, target);
  await store().saveVariables(
    owner,
    changes.map((c) => c.after),
    [],
  );
  const what =
    changes.length === 1 ? `variable "${changes[0].after.var_key}"` : plural(changes.length, "variable");
  return {
    data: { saved: changes.map(({ after }) => ({ id: after.id, name: after.var_key })) },
    change: {
      summary: `Saved ${what} in "${name}"`,
      undo: async () => {
        await refresh();
        const now = new Map((await apiQueries.getVariables(owner)).map((v) => [v.id, v]));
        for (const { after } of changes) {
          const current = now.get(after.id);
          if (!current || !sameVariable(current, after)) throw new Error(CHANGED);
        }
        await store().saveVariables(
          owner,
          changes.flatMap((c) => c.before ?? []),
          changes.filter((c) => !c.before).map((c) => c.after.id),
        );
      },
    },
  };
}

// ─── Deleting ────────────────────────────────────────────────────────

const DELETABLE = [
  "collection",
  "folder",
  "request",
  "environment",
  "variable",
  "history_entry",
  "history",
] as const;

interface Deletion {
  title: string;
  description: string;
  confirmLabel: string;
  summary: string;
  run: () => Promise<void>;
}

async function planDeletion(kind: (typeof DELETABLE)[number], id: string | undefined): Promise<Deletion> {
  await refresh();
  if (!id && kind !== "history") throw new Error("Missing: id");
  const target = id ?? "";
  switch (kind) {
    case "collection": {
      const { name } = findCollection(target);
      const { requests, folders, environments } = store();
      const variables = (await apiQueries.getAllVariables()).filter((v) => v.collection_id === target);
      const contents = [
        plural(requests[target]?.length ?? 0, "request"),
        plural(folders[target]?.length ?? 0, "folder"),
        plural(environments[target]?.length ?? 0, "environment"),
      ];
      return {
        title: `Delete the API collection "${name}"?`,
        description: `This also deletes its ${contents.join(", ")}, and ${plural(variables.length, "variable")}. This can't be undone.`,
        confirmLabel: "Delete collection",
        summary: `Deleted API collection "${name}"`,
        run: () => store().deleteCollection(target),
      };
    }
    case "folder": {
      const folder = findFolder(target);
      const inside = (store().requests[folder.collection_id] ?? []).filter((r) => r.folder_id === target);
      return {
        title: `Delete the folder "${folder.name}"?`,
        description:
          inside.length > 0
            ? `Its ${plural(inside.length, "request")} ${inside.length === 1 ? "moves" : "move"} to the top level of the collection. No request is deleted.`
            : "The folder is empty.",
        confirmLabel: "Delete folder",
        summary: `Deleted API folder "${folder.name}"`,
        run: () => store().deleteFolder(folder),
      };
    }
    case "request": {
      const { name } = getRequest(target);
      return {
        title: `Delete the request "${name}"?`,
        description:
          "Its URL, parameters, headers, body, and auth settings are lost. What was sent stays in History.",
        confirmLabel: "Delete request",
        summary: `Deleted request "${name}"`,
        run: () => store().deleteRequest(target),
      };
    }
    case "environment": {
      const environment = findEnvironment(target);
      const variables = await apiQueries.getEnvVariablesByEnvironment(target);
      return {
        title: `Delete the environment "${environment.name}"?`,
        description: `This also deletes its ${plural(variables.length, "variable")}. Requests that use them stop working.`,
        confirmLabel: "Delete environment",
        summary: `Deleted environment "${environment.name}"`,
        run: () => store().deleteEnvironment(environment),
      };
    }
    case "variable": {
      const variable = (await apiQueries.getAllVariables()).find((v) => v.id === target);
      if (!variable) {
        throw new Error(`No variable has the id "${target}". list_api_variables shows the ids.`);
      }
      const owner: VariableOwner = variable.environment_id
        ? { kind: "environment", id: variable.environment_id }
        : { kind: "collection", id: variable.collection_id };
      const { name } =
        owner.kind === "environment" ? findEnvironment(owner.id) : findCollection(owner.id);
      return {
        title: `Delete the variable "${variable.var_key}" of "${name}"?`,
        description: "Its value is lost. Requests that use it stop working.",
        confirmLabel: "Delete variable",
        summary: `Deleted variable "${variable.var_key}" of "${name}"`,
        run: () => store().saveVariables(owner, [], [target]),
      };
    }
    case "history_entry": {
      const entry = await apiQueries.getHistoryEntry(target);
      if (!entry) throw new Error(`No history entry has the id "${target}". list_api_history shows the ids.`);
      const { values: known } = await loadSecrets();
      const sent = `${entry.method} ${maskText(entry.url, known)}`;
      return {
        title: "Delete this history entry?",
        description: `${sent}\nIts stored request and response are lost.`,
        confirmLabel: "Delete entry",
        summary: `Deleted history entry ${sent}`,
        run: async () => {
          await apiQueries.deleteHistoryEntry(target);
          emitDataChanged("api");
        },
      };
    }
    case "history": {
      const { total } = await apiQueries.getHistoryPage({ collectionId: id }, 1, 0);
      if (total === 0) throw new Error("The history is already empty.");
      const of = id ? ` of "${findCollection(id).name}"` : "";
      return {
        title: id ? `Clear the history${of}?` : "Clear all API history?",
        description: `${plural(total, "sent request")} and the stored responses are deleted${id ? "" : ", including those of projects"}. Saved requests stay.`,
        confirmLabel: "Clear history",
        summary: `Cleared the API history${of} (${plural(total, "sent request")})`,
        run: async () => {
          await apiQueries.clearHistory(id ? [id] : null);
          emitDataChanged("api");
        },
      };
    }
  }
}

// ─── Tools ───────────────────────────────────────────────────────────

const matches = (query: string | undefined, ...texts: (string | null)[]) =>
  !query || texts.some((text) => text?.toLowerCase().includes(query.trim().toLowerCase()));

const tools: ToolSpec[] = [
  {
    name: "list_api_collections",
    description:
      "API collections with their folders and environments, and how many requests they have. Use list_api_requests for the requests.",
    properties: {
      query: { type: "string", description: "Part of the name" },
      project_id: { type: "string", description: "Only collections of this project" },
      ...PAGE,
    },
    busy: "Reading API collections",
    run: async (args) => {
      await refresh();
      const { limit, offset } = readPage(args);
      if (args.project_id && !(await getProjectById(args.project_id))) {
        throw new Error(`No project has the id "${args.project_id}". List the projects for their ids.`);
      }
      const { collections, folders, environments, requests } = store();
      const found = collections.filter(
        (c) =>
          matches(args.query, c.name) && (!args.project_id || c.project_id === args.project_id),
      );
      const shown = found.slice(offset, offset + limit);
      return {
        data: {
          total: found.length,
          ...nextOffset(offset, shown.length, found.length),
          collections: shown.map((c) => ({
            id: c.id,
            name: c.name,
            description: c.description ? maskText(c.description, []) : undefined,
            project_id: c.project_id,
            total_requests: requests[c.id]?.length ?? 0,
            folders: (folders[c.id] ?? []).map(({ id, name }) => ({ id, name })),
            environments: (environments[c.id] ?? []).map((e) => ({
              id: e.id,
              name: e.name,
              ...(e.is_active === 1 && { active: true }),
            })),
          })),
        },
      };
    },
  },
  {
    name: "list_api_requests",
    description: "Saved API requests, of one collection or folder, or of all.",
    properties: {
      collection_id: { type: "string" },
      folder_id: { type: "string" },
      query: { type: "string", description: "Part of the name or URL" },
      ...PAGE,
    },
    busy: "Reading API requests",
    run: async (args) => {
      await refresh();
      const { limit, offset } = readPage(args);
      if (args.collection_id) findCollection(args.collection_id);
      if (args.folder_id) findFolder(args.folder_id);
      const { values: known } = await loadSecrets();
      const found = allRequests()
        .filter(
          (r) =>
            (!args.collection_id || r.collection_id === args.collection_id) &&
            (!args.folder_id || r.folder_id === args.folder_id),
        )
        .map((r) => ({
          id: r.id,
          name: r.name,
          method: r.method,
          url: maskText(r.url, known),
          collection_id: r.collection_id,
          folder_id: r.folder_id,
        }))
        .filter((r) => matches(args.query, r.name, r.url));
      const shown = found.slice(offset, offset + limit);
      return {
        data: {
          total: found.length,
          ...nextOffset(offset, shown.length, found.length),
          requests: shown,
        },
      };
    },
  },
  {
    name: "get_api_request",
    description: `Everything of one saved request, with edits that are not saved yet, or its cURL command. "${MASK}" stands for a hidden secret.`,
    properties: {
      id: { type: "string" },
      as_curl: { type: "boolean", description: "Export it as a cURL command. Secrets are left out." },
      ...TEXT_PAGE,
    },
    required: ["id"],
    busy: "Reading an API request",
    run: async (args) => {
      await refresh();
      const row = getRequest(args.id);
      const { values: known } = await loadSecrets();
      const masked = maskRequest(row, known);
      const options = sendOptionsOf(store(), row.id);
      if (args.as_curl) {
        const { body: curl, ...page } = pageOfText(generateCurl(masked, options.disableSslVerify), args);
        return {
          data: {
            ...page,
            curl,
            note: `"${MASK}" stands for a secret. The user can copy the full command with the cURL button of the request.`,
          },
        };
      }
      return {
        data: {
          id: row.id,
          name: row.name,
          description: row.description ? maskText(row.description, known) : undefined,
          collection_id: row.collection_id,
          folder_id: row.folder_id,
          ...describeOptions(options),
          ...describeRequest(masked, args),
        },
      };
    },
  },
  {
    name: "save_api_collection",
    description: "Create an API collection, or change the one with this id.",
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      description: { type: "string", description: "null removes it" },
      project_id: { type: "string", description: "null unlinks it from its project" },
    },
    busy: "Saving an API collection",
    run: saveCollection,
  },
  {
    name: "save_api_folder",
    description: "Create a folder in an API collection, or rename the one with this id.",
    properties: {
      id: { type: "string" },
      collection_id: { type: "string", description: "Needed for a new folder" },
      name: { type: "string" },
    },
    required: ["name"],
    busy: "Saving an API folder",
    run: saveFolder,
  },
  {
    name: "save_api_request",
    description: `Create a request, also from a cURL command, or change the one with this id. Only what is passed changes. ${SECRET_NOTE}`,
    properties: {
      id: { type: "string" },
      collection_id: { type: "string", description: "Needed for a new request" },
      folder_id: { type: "string", description: "null moves it to the top level of its collection" },
      name: { type: "string" },
      description: { type: "string", description: "null removes it" },
      ...REQUEST_PROPERTIES,
    },
    busy: "Saving an API request",
    approval: approveRequest,
    run: saveRequest,
  },
  {
    name: "duplicate_api_item",
    description: "Copy a request, or a collection with everything in it.",
    properties: {
      kind: { type: "string", enum: ["request", "collection"] },
      id: { type: "string" },
    },
    required: ["kind", "id"],
    busy: "Duplicating in the API client",
    run: duplicateItem,
  },
  {
    name: "delete_api_item",
    description:
      "Delete something from the API client. history clears all of it, or that of the collection with this id. The user is asked first.",
    properties: {
      kind: { type: "string", enum: DELETABLE },
      id: { type: "string", description: "Only optional for history" },
    },
    required: ["kind"],
    busy: "Deleting from the API client",
    approval: async (args) => {
      const { title, description, confirmLabel } = await planDeletion(args.kind, args.id);
      return { title, description, confirmLabel, destructive: true };
    },
    run: async (args) => {
      const { run, summary } = await planDeletion(args.kind, args.id);
      await run();
      return { data: { deleted: true }, change: { summary } };
    },
  },
  {
    name: "save_api_environment",
    description:
      "Create an environment (a set of variables, such as Production), rename it, or choose whether its collection uses it.",
    properties: {
      id: { type: "string" },
      collection_id: { type: "string", description: "Needed for a new environment" },
      name: { type: "string" },
      active: {
        type: "boolean",
        description: "true uses this environment instead of the current one. false stops using it.",
      },
    },
    busy: "Saving an API environment",
    run: saveEnvironment,
  },
  {
    name: "list_api_variables",
    description: "Variables of a collection, or of one environment. Those of the environment in use win.",
    properties: {
      collection_id: { type: "string" },
      environment_id: { type: "string" },
      ...PAGE,
    },
    busy: "Reading API variables",
    run: listVariables,
  },
  {
    name: "save_api_variables",
    description: `Create or change variables of a collection or of an environment. Others stay as they are. ${SECRET_NOTE}`,
    properties: {
      collection_id: { type: "string" },
      environment_id: { type: "string" },
      variables: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Changes the variable with this name, or creates it" },
            id: { type: "string", description: "Only needed when a name is used twice" },
            new_name: { type: "string" },
            value: { type: "string", description: "null empties it" },
            secret: { type: "boolean" },
            enabled: { type: "boolean" },
            credential_id: { type: "string", description: "Take the value from this credential" },
            credential_field: { type: "string", description: "Key of the field, such as password" },
          },
        },
      },
    },
    required: ["variables"],
    busy: "Saving API variables",
    approval: approveVariables,
    run: saveVariables,
  },
  {
    name: "send_api_request",
    description: `Send a saved request by its id, or one that isn't saved by its url or curl. Returns the response; get_api_response reads the rest of a long body. ${SECRET_NOTE}`,
    properties: {
      id: { type: "string", description: "A saved request. It is sent as it is, with the environment in use." },
      collection_id: { type: "string", description: "Use the variables of this collection for a request that isn't saved" },
      ...REQUEST_PROPERTIES,
      allow_unresolved: {
        type: "boolean",
        description: "Send {{NAMES}} without a value as they are. Default false.",
      },
    },
    busy: "Sending an API request",
    approval: approveSend,
    run: send,
  },
  {
    name: "get_api_response",
    description:
      "Read a response, or more of its body: one that send_api_request returned, the latest of a saved request, or a history entry with the request that was sent.",
    properties: {
      response_id: { type: "string" },
      request_id: { type: "string" },
      history_id: { type: "string" },
      sent_body: {
        type: "boolean",
        description: "With history_id: offset and limit are for the body that was sent, not for the response",
      },
      ...TEXT_PAGE,
    },
    busy: "Reading an API response",
    run: getResponse,
  },
  {
    name: "cancel_api_request",
    description: "Stop a saved request that is being sent.",
    properties: { id: { type: "string" } },
    required: ["id"],
    busy: "Stopping an API request",
    run: async ({ id }) => {
      const row = findRequest(store().requests, id);
      if (!store().runs[id]?.sending) throw new Error("This request is not being sent.");
      cancelRequest(id);
      return {
        data: { cancelled: true, note: "The server may already have processed the request." },
        change: { summary: `Stopped request "${row?.name}"`, item: row && requestItem(row) },
      };
    },
  },
  {
    name: "list_api_history",
    description: "Requests that were sent, newest first. get_api_response reads one of them.",
    properties: {
      collection_id: { type: "string" },
      request_id: { type: "string" },
      ...PAGE,
    },
    busy: "Reading the API history",
    run: async (args) => {
      await refresh();
      const { limit, offset } = readPage(args);
      if (args.collection_id) findCollection(args.collection_id);
      if (args.request_id) getRequest(args.request_id);
      const [{ total, entries }, { values: known }] = await Promise.all([
        apiQueries.getHistoryPage(
          { collectionId: args.collection_id, requestId: args.request_id },
          limit,
          offset,
        ),
        loadSecrets(),
      ]);
      return {
        data: {
          total,
          ...nextOffset(offset, entries.length, total),
          entries: entries.map((e) => ({
            id: e.id,
            request_id: e.request_id,
            method: e.method,
            url: maskText(e.url, known),
            status: e.status_code ?? "failed",
            time_ms: e.elapsed_ms,
            sent_at: e.sent_at,
          })),
        },
      };
    },
  },
];

export const apiTools: ToolModule = {
  name: "api",
  description:
    "REST API client (like Postman): collections, folders, saved requests, environments and variables, sending HTTP requests, importing and exporting cURL, and the history of responses",
  tools,
};
