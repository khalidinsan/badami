import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "framer-motion";
import { Check, ChevronRight, Lock, LockOpen, Plus, TriangleAlert, X } from "lucide-react";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Collapse, ListRow, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Tip } from "@/components/ui/tooltip";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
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
import { MATCH_META, TYPE_ENTRIES, TYPE_META } from "./credentialMeta";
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
import { cn } from "@/lib/utils";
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
  onSaved: (id: string) => void;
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

/** What has to change before it can be saved, each beside its field */
interface FormErrors {
  name?: string;
  totp?: string;
  envVar?: { draftId: string; text: string };
}

/** The first variable that can't be saved, or null. */
function envVarProblem(envVars: EnvVarDraft[], unreadable: Set<string>): FormErrors["envVar"] | null {
  const names = new Set<string>();
  for (const { draftId, id, key, value } of envVars) {
    const name = key.trim();
    if (!name) {
      if (value || (id && unreadable.has(id))) {
        return { draftId, text: "Give it a name, or remove it" };
      }
      continue;
    }
    if (names.has(name)) return { draftId, text: `${name} is listed twice` };
    names.add(name);
  }
  return null;
}

/** Add or edit a credential. Give every opening its own `key`. */
export function CredentialForm({ credential, defaultProjectId, onClose, onSaved }: CredentialFormProps) {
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
  const [errors, setErrors] = useState<FormErrors>({});
  const formRef = useRef<HTMLFormElement>(null);
  /** Null until the user opened or closed it: then it is open when something is in it */
  const [moreOpen, setMoreOpen] = useState<boolean | null>(null);
  const showMore =
    moreOpen ?? !!(saved && (saved.expiresAt || saved.tags || saved.notes || saved.custom.length > 0));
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
        description: `What you entered${draft.name.trim() ? ` for “${draft.name.trim()}”` : ""} isn't saved.`,
        confirmLabel: "Discard changes",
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

  const validate = (): FormErrors => {
    const found: FormErrors = {};
    if (!draft.name.trim()) found.name = "Give it a name to save it";
    if (draft.type === "env_vars") found.envVar = envVarProblem(draft.envVars, unreadable) ?? undefined;
    if (TOTP_TYPES.includes(draft.type) && draft.totp.trim()) {
      try {
        parseTotp(draft.totp.trim());
      } catch (err) {
        found.totp = errorText(err);
      }
    }
    return found;
  };

  const handleSave = async () => {
    if (!saved || saving) return;
    const found = validate();
    setErrors(found);
    if (found.name || found.envVar || found.totp) {
      return void requestAnimationFrame(() => showFirstError(formRef.current));
    }
    setSaving(true);
    setSaveError("");
    try {
      onSaved(await useCredentialStore.getState().saveCredential(toInput(credential, draft, saved)));
      onClose();
    } catch (err) {
      console.error("Couldn't save the item", err);
      setSaveError(errorText(err));
      setSaving(false);
    }
  };

  const keepNote = "Can't be decrypted. Leave empty to keep it, or enter a new value.";
  const type = TYPE_META[draft.type];
  const project = projects.find((p) => p.id === draft.projectId)?.name;
  const schema = CREDENTIAL_FIELD_SCHEMAS[draft.type].filter((f) => draft.type !== "web_login" || f.key !== "url");
  const hasTotp = TOTP_TYPES.includes(draft.type);

  return (
    <Dialog open={isActive && unlocked} onOpenChange={(open) => !open && void requestClose()}>
      <DialogContent size="lg" stay>
        <DialogForm ref={formRef} onSubmit={() => void handleSave()}>
          <DialogHead
            lead={credential ? type.icon : <AppTile name="credentials" className="size-10" />}
            title={credential ? `Edit “${credential.name}”` : "Add an item"}
            description={
              !credential
                ? "Encrypted on this computer."
                : draft.type === "env_vars" && saved
                  ? `Environment variables, ${saved.envVars.length} of them.`
                  : `${type.name}${project ? ` in ${project}` : ""}.`
            }
          />
          <DialogBody>
            {!saved ? (
              loadError !== null ? (
                <ErrorState
                  title="Couldn't load this item"
                  error={loadError}
                  onRetry={() => setAttempt((n) => n + 1)}
                  compact
                />
              ) : (
                <LoadingState label="Decrypting" compact />
              )
            ) : (
              <fieldset disabled={saving} className="min-w-0 space-y-3.5">
                <div className={cn("grid grid-cols-1 gap-3.5", !credential && "sm:grid-cols-[210px_minmax(0,1fr)]")}>
                  {!credential && (
                    <Field label="Type">
                      {(c) => (
                        <Select value={draft.type} onValueChange={(v) => update({ type: v as CredentialType })}>
                          <SelectTrigger {...c} className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {TYPE_ENTRIES.map(([value, { icon: Icon, name }]) => (
                              <SelectItem key={value} value={value}>
                                <Icon />
                                {name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  )}
                  <Field label="Name" error={errors.name}>
                    {(c) => (
                      <Input
                        {...c}
                        autoFocus
                        value={draft.name}
                        onChange={(e) => {
                          update({ name: e.target.value });
                          setErrors((now) => ({ ...now, name: undefined }));
                        }}
                        placeholder="Cloudflare login"
                      />
                    )}
                  </Field>
                </div>

                <Group
                  key={draft.type}
                  title={draft.type === "env_vars" ? "Variables" : hasTotp ? "Sign in" : "Details"}
                >
                  {draft.type === "web_login" && (
                    <div role="group" aria-labelledby={`${id}-urls`}>
                      <p id={`${id}-urls`} className="mb-1.5 text-xs leading-4 font-medium text-ink-2">
                        Websites
                      </p>
                      <AnimatePresence initial={false}>
                        {draft.urls.map((u, i) => (
                          <ListRow key={u.draftId}>
                            <div className="flex flex-wrap items-center gap-2 pb-2">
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
                                <SelectTrigger aria-label={`Where website ${i + 1} fills`} className="w-36 text-[13px]">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {(Object.keys(MATCH_META) as UrlMatch[]).map((match) => (
                                    <SelectItem
                                      key={match}
                                      value={match}
                                      icon={MATCH_META[match].icon}
                                      sub={MATCH_META[match].text}
                                    >
                                      {MATCH_META[match].name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <RemoveButton
                                label={`Remove website ${i + 1}`}
                                onClick={() => update({ urls: draft.urls.filter((o) => o.draftId !== u.draftId) })}
                              />
                            </div>
                          </ListRow>
                        ))}
                      </AnimatePresence>
                      <AddButton onClick={() => update({ urls: [...draft.urls, newUrl()] })}>Add website</AddButton>
                    </div>
                  )}

                  {schema.length > 0 && (
                    <div className="grid gap-3.5 sm:grid-cols-2">
                      {schema.map((field) => (
                        <DynamicField
                          key={field.key}
                          field={field}
                          value={draft.fields[field.key] ?? ""}
                          onChange={(v) => updateField(field.key, v)}
                          note={unreadable.has(field.key) ? keepNote : undefined}
                        />
                      ))}
                    </div>
                  )}

                  {hasTotp &&
                    (credential?.has_totp === 1 && !draft.removeTotp ? (
                      <div>
                        <p className="mb-1.5 text-xs leading-4 font-medium text-ink-2">One-time code key</p>
                        <div className="flex min-h-9 items-center gap-2 rounded-xl bg-card py-1 pr-1 pl-3 text-[13px] text-ink-2">
                          <Check className="size-4 shrink-0 text-success-ink" />
                          <span className="flex-1">Set. Badami makes the codes.</span>
                          <Button type="button" size="sm" variant="ghost" onClick={() => update({ removeTotp: true })}>
                            Replace or remove
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Field
                        label="One-time code key"
                        optional
                        error={errors.totp}
                        hint={
                          draft.removeTotp && !draft.totp.trim() ? (
                            <>
                              Saving removes the key you have now.{" "}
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
                          )
                        }
                      >
                        {(c) => (
                          <SensitiveField
                            {...c}
                            name="One-time code key"
                            value={draft.totp}
                            onChange={(totp) => {
                              update({ totp });
                              setErrors((now) => ({ ...now, totp: undefined }));
                            }}
                            placeholder="Setup key or otpauth:// link"
                          />
                        )}
                      </Field>
                    ))}

                  {draft.type === "env_vars" && (
                    <div role="group" aria-label="Variables">
                      <AnimatePresence initial={false}>
                        {draft.envVars.map((v) => {
                          const error = errors.envVar?.draftId === v.draftId ? errors.envVar.text : undefined;
                          return (
                            <ListRow key={v.draftId}>
                              <div className="pb-2.5">
                                <div className="flex items-start gap-2">
                                  <Input
                                    value={v.key}
                                    onChange={(e) => {
                                      updateEnvVar(v.draftId, { key: e.target.value });
                                      setErrors((now) => ({ ...now, envVar: undefined }));
                                    }}
                                    placeholder="KEY"
                                    aria-label="Variable name"
                                    aria-invalid={error ? true : undefined}
                                    className="w-2/5 font-mono text-[13px]"
                                  />
                                  <SensitiveField
                                    name={`value of ${v.key || "variable"}`}
                                    value={v.value}
                                    onChange={(value) => updateEnvVar(v.draftId, { value })}
                                    placeholder="value"
                                    className="min-w-0 flex-1"
                                  />
                                  <RemoveButton
                                    label={`Remove variable ${v.key}`}
                                    onClick={() =>
                                      update({ envVars: draft.envVars.filter((o) => o.draftId !== v.draftId) })
                                    }
                                  />
                                </div>
                                {error && (
                                  <p role="alert" className="pt-1.5 text-xs text-danger-ink">
                                    {error}
                                  </p>
                                )}
                                {v.id && unreadable.has(v.id) && <KeepNote>{keepNote}</KeepNote>}
                              </div>
                            </ListRow>
                          );
                        })}
                      </AnimatePresence>
                      <AddButton
                        onClick={() =>
                          update({
                            envVars: [...draft.envVars, { draftId: crypto.randomUUID(), id: null, key: "", value: "" }],
                          })
                        }
                      >
                        Add variable
                      </AddButton>
                    </div>
                  )}
                </Group>

                <Group title="Where it belongs">
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <Field
                      label="Project"
                      hint={projectsError && "Couldn't load your projects. Saving keeps the one it has."}
                    >
                      {(c) => (
                        <ProjectSelect
                          id={c.id}
                          projects={projects}
                          value={draft.projectId}
                          onChange={(projectId) => update({ projectId })}
                        />
                      )}
                    </Field>
                    <Field label="Environment">
                      {(c) => (
                        <Select
                          value={draft.environment}
                          onValueChange={(v) => update({ environment: v as CredentialEnvironment })}
                        >
                          <SelectTrigger {...c} className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(ENVIRONMENT_LABELS).map(([value, label]) => (
                              <SelectItem key={value} value={value}>
                                {label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  </div>
                </Group>

                <section className="rounded-2xl bg-well">
                  <button
                    type="button"
                    aria-expanded={showMore}
                    onClick={() => setMoreOpen(!showMore)}
                    className="press-row flex h-11 w-full items-center gap-2 rounded-2xl px-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className={cn("size-4 text-ink-2 transition-transform duration-200", showMore && "rotate-90")} />
                    <span className="text-[13px] font-semibold">More</span>
                    {!showMore && (
                      <span className="truncate text-xs text-muted-foreground">Expiry, tags, notes, own fields</span>
                    )}
                  </button>
                  <Collapse open={showMore}>
                    <div className="space-y-3.5 px-4 pb-4">
                      <div className="grid gap-3.5 sm:grid-cols-2">
                        <Field label="Expires on">
                          {(c) => (
                            <DatePicker
                              {...c}
                              value={draft.expiresAt || null}
                              onChange={(date) => update({ expiresAt: date ?? "" })}
                              placeholder="No date"
                              className="w-full"
                            />
                          )}
                        </Field>
                        <Field label="Tags" hint="With commas between them">
                          {(c) => (
                            <Input
                              {...c}
                              value={draft.tags}
                              onChange={(e) => update({ tags: e.target.value })}
                              placeholder="hosting, client-x"
                            />
                          )}
                        </Field>
                      </div>

                      {(draft.type !== "env_vars" || draft.custom.length > 0) && (
                        <div role="group" aria-labelledby={`${id}-custom`}>
                          <p id={`${id}-custom`} className="mb-1.5 text-xs leading-4 font-medium text-ink-2">
                            Own fields
                          </p>
                          <AnimatePresence initial={false}>
                            {draft.custom.map((f) => {
                              const broken = f.key !== null && unreadable.has(f.key);
                              const lock = (
                                <Tip label={f.sensitive ? "Hidden until you show it" : "Always visible"}>
                                  <button
                                    type="button"
                                    aria-pressed={f.sensitive}
                                    aria-label={`Keep ${f.label || "this field"} hidden`}
                                    disabled={broken}
                                    onClick={() => updateCustom(f.draftId, { sensitive: !f.sensitive })}
                                    className={cn(INNER_BUTTON, f.sensitive && "text-blue-ink")}
                                  >
                                    {f.sensitive ? <Lock /> : <LockOpen />}
                                  </button>
                                </Tip>
                              );
                              return (
                                <ListRow key={f.draftId}>
                                  <div className="pb-2">
                                    <div className="flex items-start gap-2">
                                      <Input
                                        value={f.label}
                                        onChange={(e) => updateCustom(f.draftId, { label: e.target.value })}
                                        placeholder="Name"
                                        aria-label="Field name"
                                        readOnly={broken}
                                        className="w-1/3 text-[13px]"
                                      />
                                      {f.sensitive ? (
                                        <SensitiveField
                                          name={f.label || "value"}
                                          value={f.value}
                                          onChange={(value) => updateCustom(f.draftId, { value })}
                                          actions={lock}
                                          className="min-w-0 flex-1"
                                        />
                                      ) : (
                                        <div className="relative min-w-0 flex-1">
                                          <Input
                                            value={f.value}
                                            onChange={(e) => updateCustom(f.draftId, { value: e.target.value })}
                                            aria-label={f.label || "Value"}
                                            className="pr-10 text-[13px]"
                                          />
                                          <span className="absolute top-1 right-1">{lock}</span>
                                        </div>
                                      )}
                                      <RemoveButton
                                        label={`Remove ${f.label || "this field"}`}
                                        onClick={() =>
                                          update({ custom: draft.custom.filter((o) => o.draftId !== f.draftId) })
                                        }
                                      />
                                    </div>
                                    {broken && <KeepNote>{keepNote}</KeepNote>}
                                  </div>
                                </ListRow>
                              );
                            })}
                          </AnimatePresence>
                          {draft.type !== "env_vars" && (
                            <AddButton
                              onClick={() =>
                                update({
                                  custom: [
                                    ...draft.custom,
                                    { draftId: crypto.randomUUID(), key: null, label: "", value: "", sensitive: false },
                                  ],
                                })
                              }
                            >
                              Add field
                            </AddButton>
                          )}
                        </div>
                      )}

                      <Field
                        label="Notes"
                        optional
                        hint={!hasMasterPassword && "Not encrypted without a master password"}
                      >
                        {(c) => (
                          <Textarea
                            {...c}
                            value={draft.notes}
                            onChange={(e) => update({ notes: e.target.value })}
                            placeholder="Anything to remember"
                          />
                        )}
                      </Field>
                    </div>
                  </Collapse>
                </section>
              </fieldset>
            )}
          </DialogBody>
          <NoticeSlot className="px-6 pb-3">
            {saveError && (
              <Notice tone="danger" title="Couldn't save this item">
                {saveError} What you entered is still here.
              </Notice>
            )}
          </NoticeSlot>
          <DialogFoot>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => void requestClose()}>
              Cancel
            </Button>
            {saved && (
              <Button type="submit" loading={saving}>
                {saving ? "Encrypting and saving" : credential ? "Save changes" : "Add item"}
              </Button>
            )}
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

const INNER_BUTTON =
  "grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [&_svg]:size-4";

/** Fields that belong together, on a soft ground */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="animate-[view-state-in_160ms_ease-out] space-y-3.5 rounded-2xl bg-well p-4">
      <h3 className="text-[13px] leading-4 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="-ml-2 text-blue-ink hover:text-blue-ink" onClick={onClick}>
      <Plus />
      {children}
    </Button>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tip label="Remove">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0 hover:text-danger-ink"
        aria-label={label}
        onClick={onClick}
      >
        <X />
      </Button>
    </Tip>
  );
}

function KeepNote({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-1.5 pt-1.5 text-xs text-warning-ink">
      <TriangleAlert className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}

/** One field of the type */
function DynamicField({
  field,
  value,
  onChange,
  note,
}: {
  field: FieldSchema;
  value: string;
  onChange: (value: string) => void;
  note?: string;
}) {
  // Keys and texts are long
  const isWide = field.sensitive && !field.key.includes("password");
  return (
    <Field label={field.label} hint={note && <KeepNote>{note}</KeepNote>} className={cn(isWide && "sm:col-span-2")}>
      {(c) =>
        field.sensitive ? (
          <SensitiveField
            {...c}
            name={field.label}
            value={value}
            onChange={onChange}
            placeholder={field.placeholder}
            multiline={field.inputType === "textarea"}
            actions={field.key.includes("password") && <PasswordGenerator onUsePassword={onChange} />}
          />
        ) : field.options ? (
          <Select value={value} onValueChange={onChange}>
            <SelectTrigger {...c} className="w-full">
              <SelectValue placeholder="Choose one" />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input {...c} value={value} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} />
        )
      }
    </Field>
  );
}
