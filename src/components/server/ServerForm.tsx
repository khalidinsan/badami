import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Check,
  CircleAlert,
  CircleSlash,
  Code2,
  FileKey,
  Folder,
  FolderLock,
  FolderOpen,
  KeyRound,
  LockKeyhole,
  RectangleEllipsis,
  RotateCw,
  Upload,
  User,
  Vault,
} from "lucide-react";
import { toast } from "sonner";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
  useLeaveGuard,
} from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import type { IconLike } from "@/components/ui/plate";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import * as projectQueries from "@/db/queries/projects";
import { useCredentials } from "@/hooks/useCredentials";
import { useVault } from "@/hooks/useVault";
import { isMacOS } from "@/lib/platform";
import { testServerLogin } from "@/lib/serverConnect";
import { explainRefusal, type Refusal } from "@/lib/serverErrors";
import {
  findProblems,
  initialSettings,
  protocolChange,
  storeServerSecret,
  toServerRow,
  type ServerSettings,
  type SettingsProblems,
} from "@/lib/serverSettings";
import { cn } from "@/lib/utils";
import { useServerStore } from "@/stores/serverStore";
import type { ProjectRow, ServerCredentialRow } from "@/types/db";
import { ENVIRONMENT_LABELS, type AuthType, type ServerEnvironment, type ServerProtocol } from "@/types/server";
import { ConnectionTestButton, ConnectionTestNotice, useConnectionTest } from "./ConnectionTest";
import { ImportKeyDialog } from "./ImportKeyDialog";
import { closeServerForm, useServerForm } from "./openServerForm";
import { ENVIRONMENT_BADGES } from "./ServerCard";

const COLORS = [
  { value: "#ef4444", name: "Red" },
  { value: "#f97316", name: "Orange" },
  { value: "#f59e0b", name: "Amber" },
  { value: "#22c55e", name: "Green" },
  { value: "#06b6d4", name: "Cyan" },
  { value: "#3b82f6", name: "Blue" },
  { value: "#8b5cf6", name: "Purple" },
  { value: "#ec4899", name: "Pink" },
  { value: "#6b7280", name: "Gray" },
];

const PROTOCOLS: { value: ServerProtocol; label: string; sub: string; icon: IconLike }[] = [
  { value: "ssh", label: "SSH", sub: "Terminal, files, code", icon: Code2 },
  { value: "ftp", label: "FTP", sub: "Files only", icon: FolderOpen },
  { value: "ftps", label: "FTPS", sub: "Files, encrypted", icon: FolderLock },
];

const SIGN_IN: { value: AuthType; label: string; sub?: string; icon: IconLike }[] = [
  { value: "password", label: "Password", icon: RectangleEllipsis },
  { value: "pem_file", label: "Key from a file", icon: FileKey },
  { value: "pem_saved", label: "Saved key", icon: KeyRound },
  { value: "pem_passphrase", label: "Key with a passphrase", icon: LockKeyhole },
  { value: "credential", label: "Credential", sub: "From your vault", icon: Vault },
];

/** How a field is called in a sentence */
const FIELD_WORDS: Partial<Record<keyof ServerSettings, string>> = {
  username: "user name",
  pemFilePath: "key file",
  pemKeyId: "saved key",
  credentialId: "credential",
};

const NO_PROJECT = "__none__";
const RETRY = "__retry__";
const IMPORT = "__import__";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="not-first:mt-5">
      <h3 className="flex items-center gap-3 text-[13px] leading-[18px] font-semibold">
        {title}
        <span aria-hidden className="h-px flex-1 bg-border" />
      </h3>
      {children}
    </section>
  );
}

function WithIcon({ icon: Icon, children }: { icon: typeof User; children: ReactNode }) {
  return (
    <div className="relative">
      {children}
      <Icon aria-hidden className="pointer-events-none absolute top-2.5 left-3 size-4 text-ink-2" />
    </div>
  );
}

function ColorField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const chosen = COLORS.find((c) => c.value === value);
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (Math.max(0, COLORS.findIndex((c) => c.value === value)) + step + COLORS.length) % COLORS.length;
    onChange(COLORS[next].value);
    e.currentTarget.querySelectorAll("button")[next].focus();
  };
  return (
    <div className="min-w-0">
      <div aria-hidden className="mb-1.5 flex items-center gap-1.5 text-xs leading-4">
        <span className="font-medium text-ink-2">Color</span>
        <span className="text-muted-foreground">{chosen?.name ?? value}</span>
      </div>
      <div role="radiogroup" aria-label="Color" onKeyDown={move} className="flex h-9 items-center justify-between">
        {COLORS.map((c, i) => {
          const on = c.value === value;
          return (
            <button
              key={c.value}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={c.name}
              tabIndex={on || (!chosen && i === 0) ? 0 : -1}
              onClick={() => onChange(c.value)}
              className="press grid size-[22px] shrink-0 place-items-center rounded-full text-white outline-2 outline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-[5px] focus-visible:ring-offset-card"
              style={{ backgroundColor: c.value, outlineColor: on ? c.value : "transparent" }}
            >
              {on && <Check className="motion-mark size-3 text-white" strokeWidth={3} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Shows the form that `openServerForm` asked for. Mount once. */
export function ServerFormHost() {
  const request = useServerForm((s) => s.request);
  return request && <ServerForm {...request} key={request.key} />;
}

function ServerForm({
  server = null,
  projectId = null,
  onSaved,
}: {
  server?: ServerCredentialRow | null;
  projectId?: string | null;
  onSaved?: (id: string) => void;
}) {
  const { createServer, updateServer, pemKeys, pemKeysLoaded, pemKeysError, loadPemKeys } = useServerStore();
  const [initial] = useState(() => initialSettings(server, projectId));
  const [form, setForm] = useState(initial);
  const [problems, setProblems] = useState<SettingsProblems>({});
  /** Added or changed by this form, but its password could not be stored. Saving again retries that. */
  const [halfSaved, setHalfSaved] = useState<ServerCredentialRow | null>(null);
  const [failure, setFailure] = useState<({ title: string } & Refusal) | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [projectsError, setProjectsError] = useState<unknown>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const { test, start, clear } = useConnectionTest();

  const credentialList = useCredentials();
  const { isOpen: vaultOpen } = useVault();
  const credentials = credentialList.credentials.filter((c) => c.type === "server_access" && !c.damaged);
  const existing = server ?? halfSaved;
  const ssh = form.protocol === "ssh";

  const change = (values: Partial<ServerSettings>) => {
    setForm((prev) => ({ ...prev, ...values }));
    setProblems((prev) => {
      const rest = { ...prev };
      for (const key of Object.keys(values)) delete rest[key as keyof ServerSettings];
      // Another way to sign in asks for other fields
      if (values.authType || values.protocol) {
        for (const key of ["password", "pemFilePath", "pemKeyId", "credentialId"] as const) delete rest[key];
      }
      return rest;
    });
    setFailure(null);
    clear();
  };

  const loadProjects = () => {
    setProjectsError(null);
    projectQueries.getProjects().then(setProjects, setProjectsError);
  };
  useEffect(() => {
    void loadPemKeys();
    if (!projectId) loadProjects();
  }, [projectId, loadPemKeys]);

  const loadCredentials = credentialList.reload;
  useEffect(() => {
    if (form.authType === "credential") void loadCredentials();
  }, [form.authType, loadCredentials]);

  const guard = useLeaveGuard({
    dirty: JSON.stringify(form) !== JSON.stringify(initial),
    onClose: closeServerForm,
    title: halfSaved ? "Close without storing the password?" : undefined,
    description: halfSaved
      ? `${form.name.trim()} was saved, but you need to enter its password again before you can connect.`
      : `What you entered for ${form.name.trim() || "this server"} will be lost.`,
    leaveLabel: halfSaved ? "Close" : undefined,
  });

  /** True when something is missing. Marks it, and puts the cursor there. */
  const mark = (found: SettingsProblems) => {
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length === 0) return false;
    clear();
    requestAnimationFrame(() => showFirstError(formRef.current));
    return true;
  };

  const chooseKeyFile = async () => {
    try {
      const selected = await open({
        title: "Choose a private key file",
        filters: [{ name: "Key files", extensions: ["pem", "key", "ppk"] }],
      });
      if (selected) change({ pemFilePath: selected });
    } catch (err) {
      setProblems((p) => ({ ...p, pemFilePath: `Couldn't open the file picker: ${explainRefusal(err).text}` }));
    }
  };

  const runTest = () => {
    // A server can be tried before it has a name
    const { name: _name, ...missing } = findProblems(form);
    // A new server has no saved password to test with. FTP can be anonymous.
    if (!existing && ssh && form.authType === "password" && !form.password) {
      missing.password = "Enter the password to test the connection";
    }
    if (mark(missing)) return;
    const row = toServerRow(form);
    const target = { ...row, id: existing?.id ?? "", name: row.name || row.host };
    void start(target, () => testServerLogin(target, form));
  };

  const submit = async () => {
    if (saving || mark(findProblems(form))) return;
    clear();
    setSaving(true);
    let saved = existing;
    try {
      if (saved) await updateServer(saved.id, toServerRow(form));
      else saved = await createServer(toServerRow(form));
    } catch (err) {
      setFailure({ title: "The server wasn't saved", ...explainRefusal(err) });
      setSaving(false);
      return;
    }
    try {
      await storeServerSecret(saved.id, form);
    } catch (err) {
      const secret = form.authType === "password" ? "password" : "passphrase";
      setHalfSaved(saved);
      setFailure({
        title: `The server was saved, its ${secret} wasn't`,
        text: "The keychain said no. Save again to store it.",
        raw: explainRefusal(err).raw ?? explainRefusal(err).text,
      });
      setSaving(false);
      return;
    }
    closeServerForm();
    if (onSaved) onSaved(saved.id);
    else toast.success(`${form.name.trim()} ${server ? "updated" : "added"}`);
  };

  const missing = Object.keys(problems) as (keyof ServerSettings)[];
  const missingWords = missing.map((key) => FIELD_WORDS[key] ?? key);
  const missingText = [missingWords.slice(0, -1).join(", "), missingWords[missingWords.length - 1]].filter(Boolean).join(" and ");

  const project = projects?.find((p) => p.id === form.projectId);
  const key = pemKeys.find((k) => k.id === form.pemKeyId);
  const credential = credentials.find((c) => c.id === form.credentialId);
  const signIn = SIGN_IN.find((s) => s.value === form.authType) ?? SIGN_IN[0];
  const keptHint = existing ? "Leave empty to keep the saved one" : undefined;
  const keysRefusal = pemKeysError ? explainRefusal(pemKeysError).text : null;

  return (
    <>
      <Dialog open onOpenChange={(next) => !saving && guard.onOpenChange(next)}>
        <DialogContent size="lg" stay>
          <DialogForm ref={formRef} onSubmit={() => void submit()}>
            <DialogHead
              lead={<AppTile name="servers" className="size-10" />}
              title={server ? `Edit ${server.name}` : "Add server"}
              description={
                server
                  ? "Open sessions use the changes the next time they connect."
                  : `Your password stays in ${isMacOS() ? "this Mac's" : "your system's"} keychain.`
              }
            />
            <DialogBody>
              <Section title="Where">
                <Field label="Name" error={problems.name} className="mt-3">
                  {(c) => (
                    <Input {...c} value={form.name} onChange={(e) => change({ name: e.target.value })} placeholder="Production" />
                  )}
                </Field>
                <div className="mt-3.5 grid grid-cols-[112px_1fr_84px] gap-3">
                  <Field label="Protocol">
                    {(c) => (
                      <Select
                        value={form.protocol}
                        onValueChange={(v) => v && change(protocolChange(form, v as ServerProtocol))}
                      >
                        <SelectTrigger {...c} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PROTOCOLS.map((p) => (
                            <SelectItem key={p.value} value={p.value} icon={p.icon} sub={p.sub}>
                              {p.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                  <Field label="Host" error={problems.host}>
                    {(c) => (
                      <Input
                        {...c}
                        value={form.host}
                        onChange={(e) => change({ host: e.target.value })}
                        placeholder="192.168.1.1 or domain.com"
                        spellCheck={false}
                        autoCapitalize="off"
                      />
                    )}
                  </Field>
                  <Field label="Port" error={problems.port}>
                    {(c) => (
                      <Input
                        {...c}
                        inputMode="numeric"
                        maxLength={5}
                        value={form.port || ""}
                        onChange={(e) => change({ port: Number(e.target.value.replace(/\D/g, "")) })}
                        className="tabular-nums"
                      />
                    )}
                  </Field>
                </div>
              </Section>

              <Section title="Sign in">
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <Field label="User name" error={problems.username}>
                    {(c) => (
                      <WithIcon icon={User}>
                        <Input
                          {...c}
                          value={form.username}
                          onChange={(e) => change({ username: e.target.value })}
                          placeholder="root"
                          spellCheck={false}
                          autoCapitalize="off"
                          className="pl-9"
                        />
                      </WithIcon>
                    )}
                  </Field>
                  <Field label="Sign in with">
                    {(c) =>
                      ssh ? (
                        <Select value={form.authType} onValueChange={(v) => v && change({ authType: v as AuthType })}>
                          <SelectTrigger {...c} className="w-full">
                            <SelectValue>{signIn.label}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {SIGN_IN.map((s) => (
                              <SelectItem key={s.value} value={s.value} icon={s.icon} sub={s.sub}>
                                {s.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p id={c.id} className="flex h-9 items-center gap-2 text-sm">
                          <RectangleEllipsis aria-hidden className="size-4 text-ink-2" />
                          Password
                        </p>
                      )
                    }
                  </Field>
                </div>

                <Collapse open={form.authType === "password"}>
                  <Field label="Password" error={problems.password} className="pt-3.5">
                    {(c) => (
                      <WithIcon icon={LockKeyhole}>
                        <PasswordInput
                          {...c}
                          value={form.password}
                          onChange={(e) => change({ password: e.target.value })}
                          placeholder={keptHint ?? "Password on the server"}
                          className="pl-9"
                        />
                      </WithIcon>
                    )}
                  </Field>
                </Collapse>

                <Collapse open={form.authType === "pem_file" || form.authType === "pem_passphrase"}>
                  <Field label="Key file" error={problems.pemFilePath} className="pt-3.5">
                    {(c) => (
                      <div className="flex gap-2">
                        <Input {...c} value={form.pemFilePath} readOnly placeholder="No file chosen" className="font-mono text-[13px]" />
                        <Button type="button" variant="secondary" onClick={() => void chooseKeyFile()}>
                          Choose file
                        </Button>
                      </div>
                    )}
                  </Field>
                </Collapse>
                <Collapse open={form.authType === "pem_passphrase"}>
                  <Field label="Passphrase" hint="Only for a key with a passphrase" className="pt-3.5">
                    {(c) => (
                      <WithIcon icon={LockKeyhole}>
                        <PasswordInput
                          {...c}
                          value={form.passphrase}
                          onChange={(e) => change({ passphrase: e.target.value })}
                          placeholder={keptHint ?? "Passphrase of the key"}
                          className="pl-9"
                        />
                      </WithIcon>
                    )}
                  </Field>
                </Collapse>

                <Collapse open={form.authType === "pem_saved"}>
                  <Field
                    label="Saved key"
                    error={problems.pemKeyId}
                    hint={form.pemKeyId && !key && pemKeysLoaded ? "It isn't in your list any more" : undefined}
                    className="pt-3.5"
                  >
                    {(c) => (
                      <Select
                        value={form.pemKeyId ?? ""}
                        onValueChange={(v) => {
                          if (v === IMPORT) setImporting(true);
                          else if (v === RETRY) void loadPemKeys();
                          else if (v) change({ pemKeyId: v });
                        }}
                      >
                        <SelectTrigger {...c} className="w-full">
                          <SelectValue placeholder="Choose a saved key">
                            {key?.alias ?? (form.pemKeyId ? "The one chosen before" : undefined)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {pemKeys.map((k) => (
                            <SelectItem key={k.id} value={k.id} icon={KeyRound}>
                              {k.alias}
                            </SelectItem>
                          ))}
                          {keysRefusal ? (
                            <SelectItem value={RETRY} icon={RotateCw} sub={keysRefusal}>
                              Couldn't load your keys. Try again
                            </SelectItem>
                          ) : (
                            pemKeysLoaded &&
                            pemKeys.length === 0 && (
                              <div className="px-2.5 py-1.5 text-[13px]">
                                <p className="font-semibold">No saved keys yet</p>
                                <p className="text-xs text-muted-foreground">Import one, then choose it for any server.</p>
                              </div>
                            )
                          )}
                          <SelectSeparator />
                          <SelectItem value={IMPORT} icon={Upload}>
                            Import a key
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                </Collapse>

                <Collapse open={form.authType === "credential"}>
                  <Field
                    label="Credential"
                    error={problems.credentialId}
                    hint={
                      vaultOpen && credentialList.loaded && form.credentialId && !credential
                        ? "It isn't in your list any more"
                        : undefined
                    }
                    className="pt-3.5"
                  >
                    {(c) =>
                      vaultOpen ? (
                        <Select
                          value={form.credentialId ?? ""}
                          onValueChange={(v) => {
                            if (v === RETRY) void loadCredentials();
                            else if (v) change({ credentialId: v });
                          }}
                        >
                          <SelectTrigger {...c} className="w-full">
                            <SelectValue placeholder="Choose a credential">
                              {credential
                                ? [credential.name, credential.service_name].filter(Boolean).join(", ")
                                : form.credentialId
                                  ? "The one chosen before"
                                  : undefined}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {credentials.map((item) => (
                              <SelectItem key={item.id} value={item.id} icon={Vault} sub={item.service_name || undefined}>
                                {item.name}
                              </SelectItem>
                            ))}
                            {credentialList.error ? (
                              <SelectItem value={RETRY} icon={RotateCw} sub={explainRefusal(credentialList.error).text}>
                                Couldn't load your credentials. Try again
                              </SelectItem>
                            ) : (
                              credentials.length === 0 && (
                                <div className="px-2.5 py-1.5 text-[13px]">
                                  <p className="font-semibold">No server credentials yet</p>
                                  <p className="text-xs text-muted-foreground">Add one in Credentials first.</p>
                                </div>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      ) : (
                        <VaultLocked
                          text={
                            form.credentialId
                              ? "A credential is chosen. Its name shows when the vault is open."
                              : "Your credentials are locked. Unlock the vault to choose one."
                          }
                          reason="Unlock the vault to see and choose credentials."
                        />
                      )
                    }
                  </Field>
                </Collapse>
              </Section>

              <Section title="In your list">
                <div className={cn("mt-3 grid gap-3", !projectId && "grid-cols-2")}>
                  {!projectId && (
                    <Field label="Project" optional>
                      {(c) => (
                        <Select
                          value={form.projectId ?? NO_PROJECT}
                          onValueChange={(v) => {
                            if (v === RETRY) loadProjects();
                            else if (v) change({ projectId: v === NO_PROJECT ? null : v });
                          }}
                        >
                          <SelectTrigger {...c} className="w-full">
                            <SelectValue>
                              {!form.projectId
                                ? "No project"
                                : (project?.name ?? (projects || projectsError ? "The one chosen before" : "Loading your projects"))}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NO_PROJECT} icon={CircleSlash}>
                              No project
                            </SelectItem>
                            {projects?.map((p) => (
                              <SelectItem key={p.id} value={p.id} icon={Folder}>
                                {p.name}
                              </SelectItem>
                            ))}
                            {projectsError ? (
                              <SelectItem value={RETRY} icon={CircleAlert} sub={explainRefusal(projectsError).text}>
                                Couldn't load your projects. Try again
                              </SelectItem>
                            ) : (
                              !projects && (
                                <div className="flex items-center gap-2.5 px-2.5 py-2 text-[13px] text-ink-2">
                                  <Spinner className="text-blue-ink" />
                                  Loading your projects
                                </div>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  )}
                  <Field label="Environment">
                    {(c) => (
                      <Select
                        value={form.environment}
                        onValueChange={(v) => v && change({ environment: v as ServerEnvironment })}
                      >
                        <SelectTrigger {...c} className="w-full">
                          <SelectValue>{ENVIRONMENT_LABELS[form.environment] ?? form.environment}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.entries(ENVIRONMENT_LABELS) as [ServerEnvironment, string][]).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              <Badge variant={ENVIRONMENT_BADGES[value]}>{label}</Badge>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Field>
                </div>
                <div className="mt-3.5 grid grid-cols-2 gap-3">
                  <ColorField value={form.color} onChange={(color) => change({ color })} />
                  <Field label="Start folder" optional>
                    {(c) => (
                      <Input
                        {...c}
                        value={form.initialDirectory}
                        onChange={(e) => change({ initialDirectory: e.target.value })}
                        placeholder="/var/www/html"
                        spellCheck={false}
                        className="font-mono text-[13px]"
                      />
                    )}
                  </Field>
                </div>
              </Section>
            </DialogBody>

            <NoticeSlot className="px-6 pb-3">
              {failure ? (
                <Notice title={failure.title} raw={failure.raw}>
                  {failure.text}
                </Notice>
              ) : missing.length > 0 ? (
                <Notice title={missing.length === 1 ? "1 field still needs you" : `${missing.length} fields still need you`}>
                  {missingText[0].toUpperCase() + missingText.slice(1)}
                  {missing.length > 1 ? ". The cursor is in the first one." : "."}
                </Notice>
              ) : (
                test.state !== "idle" && (
                  <ConnectionTestNotice test={test} host={form.host.trim()} username={form.username.trim()} />
                )
              )}
            </NoticeSlot>
            <DialogFoot
              left={<ConnectionTestButton test={test} disabled={saving} onTest={runTest} onStop={clear} />}
            >
              <Button type="button" variant="ghost" disabled={saving} onClick={guard.leave}>
                Cancel
              </Button>
              <Button type="submit" loading={saving}>
                {saving ? "Saving" : halfSaved ? "Save again" : server ? "Save changes" : "Add server"}
              </Button>
            </DialogFoot>
          </DialogForm>
        </DialogContent>
      </Dialog>
      {importing && (
        <ImportKeyDialog onClose={() => setImporting(false)} onImported={(id) => change({ pemKeyId: id })} />
      )}
    </>
  );
}
