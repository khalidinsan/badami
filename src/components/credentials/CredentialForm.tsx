import { useEffect, useId, useRef, useState } from "react";
import { Lock, LockOpen, Plus, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useCloseInnerTab, useTabActive, useUnsavedInTab } from "@/components/layout/TabActive";
import { SensitiveField } from "./SensitiveField";
import { PasswordGenerator } from "./PasswordGenerator";
import { MATCH_META, TYPE_ENTRIES } from "./credentialMeta";
import { NO_PROJECT, ProjectSelect } from "./ProjectSelect";
import { useVault } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { decryptStored } from "@/lib/credentialSecret";
import { parseTotp } from "@/lib/credentialTotp";
import {
  CREDENTIAL_FIELD_SCHEMAS,
  customFieldKey,
  mappedColumns,
  type FieldSchema,
} from "@/lib/credentialTypes";
import { errorText } from "@/lib/errors";
import { useCredentialStore, type CredentialInput } from "@/stores/credentialStore";
import { readCredential } from "@/lib/vaultItems";
import type { CredentialType, CredentialEnvironment, ItemUrl, UrlMatch } from "@/types/credential";
import { ENVIRONMENT_LABELS } from "@/types/credential";
import type { CredentialRow, ProjectRow } from "@/types/db";
import * as projectQueries from "@/db/queries/projects";

interface CredentialFormProps {
  /** Null adds a credential */
  credential: CredentialRow | null;
  defaultProjectId?: string;
  onClose: () => void;
}

interface EnvVarDraft {
  /** Stable key for the list */
  draftId: string;
  /** Null until saved */
  id: string | null;
  key: string;
  value: string;
}

interface UrlDraft extends ItemUrl {
  draftId: string;
}

/** A field that the type doesn't have, added by the user or an import */
interface CustomDraft {
  draftId: string;
  /** Null until saved */
  key: string | null;
  label: string;
  value: string;
  sensitive: boolean;
}

interface Draft {
  type: CredentialType;
  name: string;
  environment: CredentialEnvironment;
  projectId: string;
  expiresAt: string;
  notes: string;
  tags: string;
  fields: Record<string, string>;
  /** Only for types that sign in to websites */
  urls: UrlDraft[];
  custom: CustomDraft[];
  envVars: EnvVarDraft[];
  /** A new setup key. Empty keeps what is stored. */
  totp: string;
  removeTotp: boolean;
}

/** Types that sign in with a second step */
const TOTP_TYPES: CredentialType[] = ["web_login", "app_account", "email", "server_access"];
const newUrl = (): UrlDraft => ({ draftId: crypto.randomUUID(), url: "", match: "domain" });

function initialDraft(credential: CredentialRow | null, defaultProjectId?: string): Draft {
  return {
    type: (credential?.type ?? "web_login") as CredentialType,
    name: credential?.name ?? "",
    environment: (credential?.environment ?? "none") as CredentialEnvironment,
    projectId: (credential ? credential.project_id : defaultProjectId) ?? NO_PROJECT,
    expiresAt: credential?.expires_at ?? "",
    notes: credential?.notes ?? "",
    tags: credential?.tags ? (JSON.parse(credential.tags) as string[]).join(", ") : "",
    fields: {},
    urls: credential?.urls.map((u) => ({ ...u, draftId: crypto.randomUUID() })) ?? [newUrl()],
    custom: [],
    envVars: [],
    totp: "",
    removeTotp: false,
  };
}

interface StoredSecrets {
  fields: Record<string, string>;
  custom: CustomDraft[];
  envVars: EnvVarDraft[];
  /** Field keys and variable ids that can't be decrypted. Their value is "" in the draft. */
  unreadable: Set<string>;
}

async function loadSecrets({ id, type }: CredentialRow): Promise<StoredSecrets> {
  const stored = await readCredential(id);
  if (!stored) throw new Error("The item no longer exists.");
  const { fields: fieldRows, envVars: varRows } = stored;
  const unreadable = new Set<string>();
  const readable = (key: string, value: string | null) => {
    if (value === null) unreadable.add(key);
    return value ?? "";
  };
  const fields = await Promise.all(
    fieldRows.map(async (f) => ({
      draftId: f.id,
      key: f.field_key,
      label: f.field_label,
      sensitive: f.is_sensitive === 1,
      value:
        f.secret !== null
          ? readable(f.field_key, await decryptStored(f.secret))
          : (f.plain_value ?? ""),
    })),
  );
  const schema = CREDENTIAL_FIELD_SCHEMAS[type as CredentialType];
  const envVars = await Promise.all(
    varRows.map(async (v) => ({
      draftId: v.id,
      id: v.id,
      key: v.var_key,
      value: readable(v.id, await decryptStored(v.secret)),
    })),
  );
  return {
    fields: Object.fromEntries(fields.map((f) => [f.key, f.value])),
    custom: fields.filter((f) => !schema.some((s) => s.key === f.key)),
    envVars,
    unreadable,
  };
}

/** What to save. Secrets that did not change are left out, so they stay as they are. */
function toInput(credential: CredentialRow | null, draft: Draft, saved: Draft): CredentialInput {
  const savedVars = new Map(saved.envVars.map((v) => [v.id, v]));
  const hasEnvVars = draft.type === "env_vars";
  const envVars = hasEnvVars ? draft.envVars.filter((v) => v.key.trim()) : [];
  const keptIds = new Set(envVars.map((v) => v.id));
  const urls = draft.urls.flatMap(({ url, match }) => (url.trim() ? [{ url: url.trim(), match }] : []));
  const values =
    draft.type === "web_login" ? { ...draft.fields, url: urls[0]?.url ?? "" } : draft.fields;

  const schema = CREDENTIAL_FIELD_SCHEMAS[draft.type];
  const fields: CredentialInput["fields"] = schema.map(({ key, label, sensitive }) => {
    const value = values[key] ?? "";
    const unchanged = credential !== null && value === (saved.fields[key] ?? "");
    return { key, label, sensitive, value: sensitive && unchanged ? null : value };
  });
  const savedCustom = new Map(saved.custom.map((f) => [f.key, f]));
  for (const { key, label, sensitive, value } of draft.custom) {
    if (!key && !value) continue;
    const before = key === null ? undefined : savedCustom.get(key);
    const name = label.trim() || "Field";
    const same = before?.value === value && before.label === name && before.sensitive === sensitive;
    fields.push({
      key: key ?? customFieldKey(name, [...fields.map((f) => f.key), ...saved.custom.map((f) => f.key!)]),
      label: name,
      sensitive,
      value: same ? null : value,
    });
  }
  for (const { key, label } of saved.custom) {
    // Saving an empty field that isn't sensitive deletes it
    if (!draft.custom.some((f) => f.key === key)) fields.push({ key: key!, label, sensitive: false, value: "" });
  }
  const setupKey = TOTP_TYPES.includes(draft.type) ? draft.totp.trim() : "";

  return {
    id: credential?.id ?? null,
    project_id: draft.projectId === NO_PROJECT ? null : draft.projectId,
    type: draft.type,
    name: draft.name.trim(),
    ...mappedColumns(draft.type, values, credential?.url),
    ...(draft.type === "web_login" && { urls }),
    environment: draft.environment,
    tags: draft.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    expires_at: draft.expiresAt || null,
    notes: draft.notes || null,
    fields,
    ...(setupKey ? { totp: parseTotp(setupKey) } : draft.removeTotp && { totp: null }),
    env_vars: envVars.map(({ id, key, value }) => ({
      id,
      key: key.trim(),
      value: id !== null && value === savedVars.get(id)?.value ? null : value,
    })),
    removed_env_vars: hasEnvVars
      ? saved.envVars.flatMap((v) => (v.id && !keptIds.has(v.id) ? [v.id] : []))
      : [],
  };
}

/** Why the variables can't be saved, or null. */
function envVarProblem(envVars: EnvVarDraft[], unreadable: Set<string>): string | null {
  const names = new Set<string>();
  for (const { id, key, value } of envVars) {
    const name = key.trim();
    if (!name) {
      if (value || (id && unreadable.has(id))) return "Give every variable a name, or remove it.";
      continue;
    }
    if (names.has(name)) return `The variable ${name} is listed twice.`;
    names.add(name);
  }
  return null;
}

/** Add or edit a credential. Give every opening its own `key`. */
export function CredentialForm({ credential, defaultProjectId, onClose }: CredentialFormProps) {
  const id = useId();
  const { isActive } = useTabActive();
  const { isOpen: unlocked, hasMasterPassword } = useVault();

  const [draft, setDraft] = useState(() => initialDraft(credential, defaultProjectId));
  /** The draft as it is stored. Null while the secrets load. */
  const [saved, setSaved] = useState<Draft | null>(credential ? null : draft);
  const [unreadable, setUnreadable] = useState<Set<string>>(new Set());
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectsError, setProjectsError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const asking = useRef(false);

  useEffect(() => {
    projectQueries.getProjects().then(setProjects, () => setProjectsError(true));
  }, []);

  // Runs again after unlocking when a lock interrupted it, but never over typed changes
  const needsLoad = saved === null && unlocked;
  useEffect(() => {
    if (!credential || !needsLoad) return;
    let cancelled = false;
    setLoadError(null);
    loadSecrets(credential).then(
      (secrets) => {
        if (cancelled) return;
        const loaded = {
          ...initialDraft(credential),
          fields: secrets.fields,
          custom: secrets.custom,
          envVars: secrets.envVars,
        };
        setDraft(loaded);
        setSaved(loaded);
        setUnreadable(secrets.unreadable);
      },
      (err) => {
        if (!cancelled) setLoadError(err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [credential, needsLoad, attempt]);

  const update = (changes: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...changes }));
    setSaveError("");
  };
  const updateField = (key: string, value: string) => {
    setDraft((d) => ({ ...d, fields: { ...d.fields, [key]: value } }));
    setSaveError("");
  };
  const updateUrl = (draftId: string, changes: Partial<UrlDraft>) =>
    update({ urls: draft.urls.map((u) => (u.draftId === draftId ? { ...u, ...changes } : u)) });
  const updateCustom = (draftId: string, changes: Partial<CustomDraft>) =>
    update({ custom: draft.custom.map((f) => (f.draftId === draftId ? { ...f, ...changes } : f)) });
  const updateEnvVar = (draftId: string, changes: Partial<EnvVarDraft>) =>
    update({
      envVars: draft.envVars.map((v) => (v.draftId === draftId ? { ...v, ...changes } : v)),
    });

  const dirty = !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  useUnsavedInTab(dirty ? "the item form" : null);

  const requestClose = async () => {
    if (saving || asking.current) return;
    if (dirty) {
      asking.current = true;
      const discard = await confirmAction({
        title: "Discard your changes?",
        description: `What you entered${draft.name.trim() ? ` for "${draft.name.trim()}"` : ""} isn't saved.`,
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        destructive: true,
      });
      asking.current = false;
      if (!discard) return;
    }
    onClose();
  };

  useCloseInnerTab(() => {
    requestClose();
    return true;
  });

  const handleSave = async () => {
    if (!saved || saving) return;
    const problem = draft.type === "env_vars" ? envVarProblem(draft.envVars, unreadable) : null;
    if (problem) return setSaveError(problem);
    setSaving(true);
    setSaveError("");
    try {
      await useCredentialStore.getState().saveCredential(toInput(credential, draft, saved));
      toast.success(credential ? "Item saved" : "Item added");
      onClose();
    } catch (err) {
      setSaveError(`Couldn't save. ${errorText(err)}`);
      setSaving(false);
    }
  };

  const keepNote = "Can't be decrypted. Leave empty to keep it, or enter a new value.";

  return (
    <Dialog open={isActive && unlocked} onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        className="flex max-h-[85vh] max-w-lg flex-col gap-0 overflow-hidden p-0"
        aria-describedby={undefined}
      >
        <DialogHeader className="px-6 pt-6 pb-3">
          <DialogTitle>{credential ? "Edit item" : "Add item"}</DialogTitle>
        </DialogHeader>

        {!saved ? (
          loadError !== null ? (
            <ErrorState
              title="Couldn't load this item"
              error={loadError}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : (
            <LoadingState label="Decrypting" />
          )
        ) : (
          <>
            <div className="relative min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-5">
              <fieldset disabled={saving} className="min-w-0 space-y-4">
                {!credential && (
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-type`} className="text-xs">
                      Type
                    </Label>
                    <Select
                      value={draft.type}
                      onValueChange={(v) => update({ type: v as CredentialType })}
                    >
                      <SelectTrigger id={`${id}-type`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TYPE_ENTRIES.map(([val, { icon: Icon, name }]) => (
                          <SelectItem key={val} value={val}>
                            <Icon />
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-name`} className="text-xs">
                    Name
                  </Label>
                  <Input
                    id={`${id}-name`}
                    value={draft.name}
                    onChange={(e) => update({ name: e.target.value })}
                    placeholder="e.g. Cloudflare login"
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-environment`} className="text-xs">
                    Environment
                  </Label>
                  <Select
                    value={draft.environment}
                    onValueChange={(v) => update({ environment: v as CredentialEnvironment })}
                  >
                    <SelectTrigger id={`${id}-environment`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(ENVIRONMENT_LABELS).map(([val, label]) => (
                        <SelectItem key={val} value={val}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-project`} className="text-xs">
                    Project
                  </Label>
                  <ProjectSelect
                    id={`${id}-project`}
                    projects={projects}
                    value={draft.projectId}
                    onChange={(projectId) => update({ projectId })}
                  />
                  {projectsError && (
                    <p className="text-xs text-muted-foreground">
                      Couldn't load your projects. Saving keeps the current one.
                    </p>
                  )}
                </div>

                {draft.type === "web_login" && (
                  <div role="group" aria-labelledby={`${id}-urls`} className="space-y-2">
                    <Label id={`${id}-urls`} className="text-xs">
                      Websites
                    </Label>
                    {draft.urls.map((u, i) => (
                      <div key={u.draftId} className="flex flex-wrap items-center gap-2">
                        <Input
                          value={u.url}
                          onChange={(e) => updateUrl(u.draftId, { url: e.target.value })}
                          placeholder="https://dash.cloudflare.com"
                          aria-label={`Website ${i + 1}`}
                          className="min-w-44 flex-1"
                        />
                        <Select
                          value={u.match}
                          onValueChange={(match) => updateUrl(u.draftId, { match: match as UrlMatch })}
                        >
                          <SelectTrigger
                            aria-label={`Where website ${i + 1} fills`}
                            title={MATCH_META[u.match].text}
                            className="w-36 text-[13px]"
                          >
                            <SelectValue>{MATCH_META[u.match].name}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {(Object.keys(MATCH_META) as UrlMatch[]).map((match) => (
                              <SelectItem key={match} value={match}>
                                <span>
                                  <span className="block">{MATCH_META[match].name}</span>
                                  <span className="block text-xs text-muted-foreground">
                                    {MATCH_META[match].text}
                                  </span>
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="shrink-0 hover:text-danger-ink"
                          aria-label={`Remove website ${i + 1}`}
                          title="Remove"
                          onClick={() => update({ urls: draft.urls.filter((o) => o.draftId !== u.draftId) })}
                        >
                          <X />
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => update({ urls: [...draft.urls, newUrl()] })}
                    >
                      <Plus />
                      Add website
                    </Button>
                  </div>
                )}

                {CREDENTIAL_FIELD_SCHEMAS[draft.type]
                  .filter((field) => draft.type !== "web_login" || field.key !== "url")
                  .map((field) => (
                  <DynamicField
                    key={field.key}
                    id={`${id}-field-${field.key}`}
                    field={field}
                    value={draft.fields[field.key] ?? ""}
                    onChange={(v) => updateField(field.key, v)}
                    note={unreadable.has(field.key) ? keepNote : undefined}
                  />
                ))}

                {TOTP_TYPES.includes(draft.type) && (
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-totp`} className="text-xs">
                      One-time code key (optional)
                    </Label>
                    {credential?.has_totp === 1 && !draft.removeTotp ? (
                      <div className="flex items-center gap-2 rounded-xl bg-well py-1.5 pr-1.5 pl-3 text-[13px] text-ink-2">
                        <span className="flex-1">Set. Badami makes the codes.</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => update({ removeTotp: true })}
                        >
                          Replace or remove
                        </Button>
                      </div>
                    ) : (
                      <>
                        <SensitiveField
                          id={`${id}-totp`}
                          name="One-time code key"
                          value={draft.totp}
                          onChange={(totp) => update({ totp })}
                          placeholder="Setup key or otpauth:// link"
                        />
                        <p className="text-xs text-muted-foreground">
                          {draft.removeTotp && !draft.totp.trim() ? (
                            <>
                              Saving removes the present key.{" "}
                              <button
                                type="button"
                                className="font-semibold text-blue-ink hover:underline"
                                onClick={() => update({ removeTotp: false })}
                              >
                                Keep it
                              </button>
                            </>
                          ) : (
                            "Sites show it as text beside the QR code for two-step sign-in."
                          )}
                        </p>
                      </>
                    )}
                  </div>
                )}

                {draft.custom.length > 0 && (
                  <div role="group" aria-labelledby={`${id}-custom`} className="space-y-2">
                    <Label id={`${id}-custom`} className="text-xs">
                      More fields
                    </Label>
                    {draft.custom.map((f) => {
                      const broken = f.key !== null && unreadable.has(f.key);
                      return (
                        <div key={f.draftId} className="space-y-1">
                          <div className="flex items-start gap-2">
                            <Input
                              value={f.label}
                              onChange={(e) => updateCustom(f.draftId, { label: e.target.value })}
                              placeholder="Name"
                              aria-label="Field name"
                              readOnly={broken}
                              className="w-1/3 text-[13px] md:text-[13px]"
                            />
                            {f.sensitive ? (
                              <SensitiveField
                                name={f.label || "value"}
                                value={f.value}
                                onChange={(value) => updateCustom(f.draftId, { value })}
                                className="min-w-0 flex-1"
                              />
                            ) : (
                              <Input
                                value={f.value}
                                onChange={(e) => updateCustom(f.draftId, { value: e.target.value })}
                                aria-label={f.label || "Value"}
                                className="min-w-0 flex-1 text-[13px] md:text-[13px]"
                              />
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="shrink-0"
                              aria-pressed={f.sensitive}
                              aria-label={`Keep ${f.label || "this field"} hidden`}
                              title={f.sensitive ? "Hidden until you show it" : "Always visible"}
                              disabled={broken}
                              onClick={() => updateCustom(f.draftId, { sensitive: !f.sensitive })}
                            >
                              {f.sensitive ? <Lock /> : <LockOpen />}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="shrink-0 hover:text-danger-ink"
                              aria-label={`Remove ${f.label || "this field"}`}
                              title="Remove"
                              onClick={() =>
                                update({ custom: draft.custom.filter((o) => o.draftId !== f.draftId) })
                              }
                            >
                              <X />
                            </Button>
                          </div>
                          {broken && <KeepNote>{keepNote}</KeepNote>}
                        </div>
                      );
                    })}
                  </div>
                )}
                {draft.type !== "env_vars" && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      update({
                        custom: [
                          ...draft.custom,
                          { draftId: crypto.randomUUID(), key: null, label: "", value: "", sensitive: false },
                        ],
                      })
                    }
                  >
                    <Plus />
                    Add field
                  </Button>
                )}

                {draft.type === "env_vars" && (
                  <div role="group" aria-labelledby={`${id}-variables`} className="space-y-2">
                    <Label id={`${id}-variables`} className="text-xs">
                      Variables
                    </Label>
                    {draft.envVars.map((v) => (
                      <div key={v.draftId} className="space-y-1">
                        <div className="flex items-start gap-2">
                          <Input
                            value={v.key}
                            onChange={(e) => updateEnvVar(v.draftId, { key: e.target.value })}
                            placeholder="KEY"
                            aria-label="Variable name"
                            className="w-1/3 font-mono text-[13px] md:text-[13px]"
                          />
                          <SensitiveField
                            name={`value of ${v.key || "variable"}`}
                            value={v.value}
                            onChange={(value) => updateEnvVar(v.draftId, { value })}
                            placeholder="value"
                            className="flex-1"
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="shrink-0 hover:text-danger-ink"
                            aria-label={`Remove variable ${v.key}`}
                            onClick={() =>
                              update({
                                envVars: draft.envVars.filter((o) => o.draftId !== v.draftId),
                              })
                            }
                          >
                            <X />
                          </Button>
                        </div>
                        {v.id && unreadable.has(v.id) && <KeepNote>{keepNote}</KeepNote>}
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        update({
                          envVars: [
                            ...draft.envVars,
                            { draftId: crypto.randomUUID(), id: null, key: "", value: "" },
                          ],
                        })
                      }
                    >
                      <Plus />
                      Add variable
                    </Button>
                  </div>
                )}

                <div role="group" aria-labelledby={`${id}-expires`} className="space-y-1.5">
                  <Label id={`${id}-expires`} className="text-xs">
                    Expires on (optional)
                  </Label>
                  <DatePicker
                    value={draft.expiresAt || null}
                    onChange={(date) => update({ expiresAt: date ?? "" })}
                    placeholder="No expiry date"
                    className="h-9 rounded-xl bg-card px-3 text-sm"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-tags`} className="text-xs">
                    Tags (comma separated)
                  </Label>
                  <Input
                    id={`${id}-tags`}
                    value={draft.tags}
                    onChange={(e) => update({ tags: e.target.value })}
                    placeholder="hosting, client-x"
                    className="w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-notes`} className="text-xs">
                    {hasMasterPassword ? "Notes" : "Notes (not encrypted without a master password)"}
                  </Label>
                  <Textarea
                    id={`${id}-notes`}
                    value={draft.notes}
                    onChange={(e) => update({ notes: e.target.value })}
                    placeholder="Anything to remember"
                  />
                </div>
              </fieldset>
            </div>

            <div className="space-y-3 border-t border-border px-6 py-4">
              {saveError && (
                <p
                  role="alert"
                  className="flex items-start gap-1.5 text-[13px] break-words text-danger-ink"
                >
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0">{saveError}</span>
                </p>
              )}
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                  {!draft.name.trim() && "Give it a name to save it."}
                </p>
                <Button type="button" variant="ghost" disabled={saving} onClick={requestClose}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  loading={saving}
                  disabled={!draft.name.trim()}
                  onClick={handleSave}
                >
                  {saving ? "Encrypting and saving" : credential ? "Save changes" : "Add item"}
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function KeepNote({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-warning-ink">
      <TriangleAlert className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}

// ─── Dynamic Field Renderer ─────────────────────────────────────────

function DynamicField({
  id,
  field,
  value,
  onChange,
  note,
}: {
  id: string;
  field: FieldSchema;
  value: string;
  onChange: (value: string) => void;
  note?: string;
}) {
  const label = (
    <Label htmlFor={id} className="text-xs">
      {field.label}
    </Label>
  );

  if (field.sensitive) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          {label}
          {field.key.includes("password") && <PasswordGenerator onUsePassword={onChange} />}
        </div>
        <SensitiveField
          id={id}
          name={field.label}
          value={value}
          onChange={onChange}
          placeholder={field.placeholder}
          multiline={field.inputType === "textarea"}
        />
        {note && <KeepNote>{note}</KeepNote>}
      </div>
    );
  }

  if (field.options) {
    return (
      <div className="space-y-1.5">
        {label}
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder={`Select ${field.label}`} />
          </SelectTrigger>
          <SelectContent>
            {field.options.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {label}
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder}
        className="w-full"
      />
    </div>
  );
}
