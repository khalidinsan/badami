import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { useCloseInnerTab, useTabActive, useUnsavedInTab } from "@/components/layout/TabActive";
import { SensitiveField } from "./SensitiveField";
import { PasswordGenerator } from "./PasswordGenerator";
import { useVault } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { decryptStored } from "@/lib/credentialSecret";
import { CREDENTIAL_FIELD_SCHEMAS, type FieldSchema } from "@/lib/credentialTypes";
import { errorText } from "@/lib/errors";
import { useCredentialStore, type CredentialInput } from "@/stores/credentialStore";
import type { CredentialType, CredentialEnvironment } from "@/types/credential";
import { CREDENTIAL_TYPE_LABELS, ENVIRONMENT_LABELS } from "@/types/credential";
import type { CredentialRow, ProjectRow } from "@/types/db";
import * as credentialQueries from "@/db/queries/credentials";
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

interface Draft {
  type: CredentialType;
  name: string;
  environment: CredentialEnvironment;
  projectId: string;
  expiresAt: string;
  notes: string;
  tags: string;
  fields: Record<string, string>;
  envVars: EnvVarDraft[];
}

const NO_PROJECT = "none";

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
    envVars: [],
  };
}

interface StoredSecrets {
  fields: Record<string, string>;
  envVars: EnvVarDraft[];
  /** Field keys and variable ids that can't be decrypted. Their value is "" in the draft. */
  unreadable: Set<string>;
}

async function loadSecrets(credentialId: string): Promise<StoredSecrets> {
  const [fieldRows, varRows] = await Promise.all([
    credentialQueries.getFieldsByCredential(credentialId),
    credentialQueries.getEnvVarsByCredential(credentialId),
  ]);
  const unreadable = new Set<string>();
  const readable = (key: string, value: string | null) => {
    if (value === null) unreadable.add(key);
    return value ?? "";
  };
  const fields = await Promise.all(
    fieldRows.map(async (f) => [
      f.field_key,
      f.encrypted_value && f.iv
        ? readable(f.field_key, await decryptStored(f.encrypted_value, f.iv))
        : (f.plain_value ?? ""),
    ]),
  );
  const envVars = await Promise.all(
    varRows.map(async (v) => ({
      draftId: v.id,
      id: v.id,
      key: v.var_key,
      value: readable(v.id, await decryptStored(v.encrypted_value, v.iv)),
    })),
  );
  return { fields: Object.fromEntries(fields), envVars, unreadable };
}

/** What to save. Secrets that did not change are left out, so they stay as they are. */
function toInput(credential: CredentialRow | null, draft: Draft, saved: Draft): CredentialInput {
  const schema = CREDENTIAL_FIELD_SCHEMAS[draft.type];
  const mapped = (target: FieldSchema["mapTo"]) => {
    const field = schema.find((f) => f.mapTo === target);
    return (field && draft.fields[field.key]) || null;
  };
  const savedVars = new Map(saved.envVars.map((v) => [v.id, v]));
  const hasEnvVars = draft.type === "env_vars";
  const envVars = hasEnvVars ? draft.envVars.filter((v) => v.key.trim()) : [];
  const keptIds = new Set(envVars.map((v) => v.id));

  return {
    id: credential?.id ?? null,
    project_id: draft.projectId === NO_PROJECT ? null : draft.projectId,
    type: draft.type,
    name: draft.name.trim(),
    username: mapped("username"),
    url: mapped("url"),
    service_name: mapped("service_name"),
    environment: draft.environment,
    tags: draft.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    expires_at: draft.expiresAt || null,
    notes: draft.notes || null,
    fields: schema.map(({ key, label, sensitive }) => {
      const value = draft.fields[key] ?? "";
      const unchanged = credential !== null && value === (saved.fields[key] ?? "");
      return { key, label, sensitive, value: sensitive && unchanged ? null : value };
    }),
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
  const unlocked = useVault().vaultStatus === "unlocked";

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
    loadSecrets(credential.id).then(
      (secrets) => {
        if (cancelled) return;
        const loaded = {
          ...initialDraft(credential),
          fields: secrets.fields,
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
  const updateEnvVar = (draftId: string, changes: Partial<EnvVarDraft>) =>
    update({
      envVars: draft.envVars.map((v) => (v.draftId === draftId ? { ...v, ...changes } : v)),
    });

  const dirty = !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  useUnsavedInTab(dirty ? "the credential form" : null);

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
      toast.success(credential ? "Credential saved" : "Credential added");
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
        className="max-h-[85vh] max-w-lg overflow-y-auto"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{credential ? "Edit credential" : "Add credential"}</DialogTitle>
        </DialogHeader>

        {!saved ? (
          loadError !== null ? (
            <ErrorState
              title="Couldn't load this credential"
              error={loadError}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : (
            <LoadingState label="Decrypting..." />
          )
        ) : (
          <fieldset disabled={saving} className="min-w-0 space-y-4 pt-2">
            {!credential && (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-type`} className="text-xs">Type</Label>
                <Select value={draft.type} onValueChange={(v) => update({ type: v as CredentialType })}>
                  <SelectTrigger id={`${id}-type`} className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(CREDENTIAL_TYPE_LABELS).map(([val, label]) => (
                      <SelectItem key={val} value={val}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-name`} className="text-xs">Name</Label>
              <Input
                id={`${id}-name`}
                value={draft.name}
                onChange={(e) => update({ name: e.target.value })}
                placeholder="e.g. Cloudflare login"
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-environment`} className="text-xs">Environment</Label>
              <Select
                value={draft.environment}
                onValueChange={(v) => update({ environment: v as CredentialEnvironment })}
              >
                <SelectTrigger id={`${id}-environment`} className="h-8 text-xs">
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
              <Label htmlFor={`${id}-project`} className="text-xs">Project</Label>
              <Select value={draft.projectId} onValueChange={(projectId) => update({ projectId })}>
                <SelectTrigger id={`${id}-project`} className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PROJECT}>Global (no project)</SelectItem>
                  {/* The list can still load, and leaves out archived projects */}
                  {draft.projectId !== NO_PROJECT &&
                    !projects.some((p) => p.id === draft.projectId) && (
                      <SelectItem value={draft.projectId}>Current project</SelectItem>
                    )}
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {projectsError && (
                <p className="text-[11px] text-muted-foreground">
                  Couldn't load your projects. Saving keeps the current one.
                </p>
              )}
            </div>

            {CREDENTIAL_FIELD_SCHEMAS[draft.type].map((field) => (
              <DynamicField
                key={field.key}
                id={`${id}-field-${field.key}`}
                field={field}
                value={draft.fields[field.key] ?? ""}
                onChange={(v) => updateField(field.key, v)}
                note={unreadable.has(field.key) ? keepNote : undefined}
              />
            ))}

            {draft.type === "env_vars" && (
              <div role="group" aria-labelledby={`${id}-variables`} className="space-y-2">
                <Label id={`${id}-variables`} className="text-xs">Variables</Label>
                {draft.envVars.map((v) => (
                  <div key={v.draftId} className="space-y-1">
                    <div className="flex items-start gap-2">
                      <Input
                        value={v.key}
                        onChange={(e) => updateEnvVar(v.draftId, { key: e.target.value })}
                        placeholder="KEY"
                        aria-label="Variable name"
                        className="h-8 w-1/3 font-mono text-xs md:text-xs"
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
                        className="h-8 w-8 shrink-0 text-destructive"
                        aria-label={`Remove variable ${v.key}`}
                        onClick={() =>
                          update({ envVars: draft.envVars.filter((o) => o.draftId !== v.draftId) })
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    {v.id && unreadable.has(v.id) && (
                      <p className="text-[11px] text-yellow-600">{keepNote}</p>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() =>
                    update({
                      envVars: [
                        ...draft.envVars,
                        { draftId: crypto.randomUUID(), id: null, key: "", value: "" },
                      ],
                    })
                  }
                >
                  + Add variable
                </Button>
              </div>
            )}

            <div role="group" aria-labelledby={`${id}-expires`} className="space-y-1.5">
              <Label id={`${id}-expires`} className="text-xs">Expires on (optional)</Label>
              <DatePicker
                value={draft.expiresAt || null}
                onChange={(date) => update({ expiresAt: date ?? "" })}
                placeholder="No expiry date"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-tags`} className="text-xs">Tags (comma separated)</Label>
              <Input
                id={`${id}-tags`}
                value={draft.tags}
                onChange={(e) => update({ tags: e.target.value })}
                placeholder="hosting, client-x"
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${id}-notes`} className="text-xs">Notes (not encrypted)</Label>
              <textarea
                id={`${id}-notes`}
                value={draft.notes}
                onChange={(e) => update({ notes: e.target.value })}
                placeholder="Additional notes..."
                rows={3}
                className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            {saveError && (
              <p role="alert" className="break-words text-xs text-destructive">
                {saveError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={requestClose}>
                Cancel
              </Button>
              <Button type="button" size="sm" disabled={!draft.name.trim()} onClick={handleSave}>
                {saving ? "Saving..." : credential ? "Save changes" : "Add credential"}
              </Button>
            </div>
          </fieldset>
        )}
      </DialogContent>
    </Dialog>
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
        {note && <p className="text-[11px] text-yellow-600">{note}</p>}
      </div>
    );
  }

  if (field.options) {
    return (
      <div className="space-y-1.5">
        {label}
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={id} className="h-8 text-xs">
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
        className="h-8 text-xs"
      />
    </div>
  );
}
