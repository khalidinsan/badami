import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Database,
  Folder,
  KeyRound,
  Link2,
  Lock,
  LockOpen,
  Minus,
  Server,
  ShieldCheck,
  SquareTerminal,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { CredentialPage } from "@/components/api/CredentialPicker";
import { LinkedCredential } from "@/components/api/LinkedCredential";
import { ChoiceTiles } from "@/components/database/ChoiceTiles";
import { EnginePlate } from "@/components/database/connectionMeta";
import { PathInput } from "@/components/database/PathInput";
import { TestConnectionButton } from "@/components/database/TestConnectionButton";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { ColorDots, type NamedColor } from "@/components/ui/color-picker";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
  useLeaveGuard,
} from "@/components/ui/dialog";
import { Field, PasswordInput, type FieldControl } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse, showFirstError, StepSlide } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import * as projectQueries from "@/db/queries/projects";
import * as serverQueries from "@/db/queries/servers";
import {
  DEFAULT_COLOR,
  DEFAULT_PORTS,
  DEFAULT_SSH_LOCAL_PORT,
  defaultUsername,
  ENGINE_LABELS,
  explainFailure,
  saveConnection,
  type ConnectionSettings,
  type TestResult,
} from "@/lib/dbConnections";
import { errorText, toastError } from "@/lib/errors";
import { useDbStore } from "@/stores/dbStore";
import type { DbConnectionRow, ProjectRow, ServerCredentialRow } from "@/types/db";

/** Taller than the dialog lets it be, so the body takes what is left between head and foot */
const FILL = 2000;
const NONE = "__none__";

const CONNECTION_COLORS: NamedColor[] = [
  { name: "Grey", value: "#6b7280" },
  { name: "Red", value: "#ef4444" },
  { name: "Orange", value: "#f97316" },
  { name: "Yellow", value: "#eab308" },
  { name: "Green", value: "#22c55e" },
  { name: "Cyan", value: "#06b6d4" },
  { name: "Blue", value: "#3b82f6" },
  { name: "Purple", value: "#8b5cf6" },
  { name: "Pink", value: "#ec4899" },
];

const ENGINES = Object.entries(ENGINE_LABELS).map(([value, label]) => ({
  value,
  label,
  lead: <EnginePlate engine={value} />,
}));

type Tab = "general" | "ssh" | "ssl";
type ErrorField = "name" | "port" | "localPort" | "sslMode";

const isPort = (text: string) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 65535;
const PORT_ERROR = "1 to 65535";

interface ConnectionFormProps {
  /** Null to add a new one */
  connection: DbConnectionRow | null;
  /** Project of a new connection */
  defaultProjectId?: string;
  onClose: () => void;
}

export function ConnectionForm({ connection, defaultProjectId, onClose }: ConnectionFormProps) {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  /** Null until loaded */
  const [servers, setServers] = useState<ServerCredentialRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  /** Set once the row exists, so saving again after a keychain failure updates it */
  const savedId = useRef(connection?.id);
  const form = useRef<HTMLFormElement>(null);

  // Form state
  const [tab, setTab] = useState<Tab>("general");
  const [engine, setEngine] = useState(connection?.engine ?? "mysql");
  const [name, setName] = useState(connection?.name ?? "");
  const [host, setHost] = useState(connection?.host ?? "localhost");
  const [port, setPort] = useState(String(connection?.port ?? DEFAULT_PORTS[engine]));
  const [databaseName, setDatabaseName] = useState(connection?.database_name ?? "");
  const [username, setUsername] = useState(connection?.username ?? "root");
  const [password, setPassword] = useState("");
  const [projectId, setProjectId] = useState(
    (connection ? connection.project_id : defaultProjectId) || NONE,
  );
  const [color, setColor] = useState(connection?.color ?? DEFAULT_COLOR);
  const [sqliteFilePath, setSqliteFilePath] = useState(connection?.sqlite_file_path ?? "");

  // Credential link for password
  const [credentialId, setCredentialId] = useState(connection?.credential_id ?? "");
  const [credentialField, setCredentialField] = useState(connection?.credential_field ?? "");
  const [picking, setPicking] = useState(false);
  const [chosenCredential, setChosenCredential] = useState<string | null>(null);
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  /** The saved password goes when the form is saved */
  const [forget, setForget] = useState(false);

  // SSH
  const [useSshTunnel, setUseSshTunnel] = useState(connection?.use_ssh_tunnel === 1);
  const [sshServerId, setSshServerId] = useState(connection?.ssh_server_id ?? NONE);
  const [sshLocalPort, setSshLocalPort] = useState(
    String(connection?.ssh_local_port ?? DEFAULT_SSH_LOCAL_PORT),
  );

  // SSL
  const [useSsl, setUseSsl] = useState(connection?.use_ssl === 1);
  const [sslMode, setSslMode] = useState(connection?.ssl_mode ?? "prefer");
  const [sslCaPath, setSslCaPath] = useState(connection?.ssl_ca_path ?? "");
  const [sslCertPath, setSslCertPath] = useState(connection?.ssl_cert_path ?? "");
  const [sslKeyPath, setSslKeyPath] = useState(connection?.ssl_key_path ?? "");

  // Answers
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  /** Save was pressed, so what is missing is marked until it is there */
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    projectQueries.getProjects("active").then(setProjects).catch(console.error);
    serverQueries
      .getAllServers()
      .then((all) => setServers(all.filter((s) => s.protocol === "ssh")))
      .catch(console.error);
  }, []);

  // Check if a password is saved in keychain for this connection
  useEffect(() => {
    if (!connection?.id) return;
    invoke<string>("get_db_password", { connectionId: connection.id })
      .then(() => setHasSavedPassword(true))
      .catch(() => setHasSavedPassword(false));
  }, [connection?.id]);

  const isSqlite = engine === "sqlite";
  const chooseEngine = (next: string) => {
    if (next === "sqlite") setTab("general");
    // What was typed stays
    if (!connection) {
      if (port === String(DEFAULT_PORTS[engine])) setPort(String(DEFAULT_PORTS[next]));
      if (username === defaultUsername(engine)) setUsername(defaultUsername(next));
    }
    setEngine(next);
  };

  const browse = async (filter: { name: string; extensions: string[] }, onChosen: (path: string) => void) => {
    try {
      const selected = await open({ multiple: false, filters: [filter] });
      if (typeof selected === "string") onChosen(selected);
    } catch (err) {
      toastError("Couldn't open the file dialog", err);
    }
  };
  const certificate = (label: string, path: string, setPath: (path: string) => void) => (
    <Field label={label} optional>
      {(control) => (
        <PathInput
          {...control}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onBrowse={() => void browse({ name: "Certificate", extensions: ["pem", "crt", "key", "cer"] }, setPath)}
        />
      )}
    </Field>
  );

  const settings: ConnectionSettings = {
    name,
    engine,
    project_id: projectId === NONE ? null : projectId,
    host,
    port: Number(port),
    database_name: databaseName,
    username,
    credential_id: credentialId,
    credential_field: credentialField,
    use_ssh_tunnel: useSshTunnel ? 1 : 0,
    ssh_server_id: sshServerId === NONE ? null : sshServerId,
    ssh_local_port: Number(sshLocalPort),
    use_ssl: useSsl ? 1 : 0,
    ssl_mode: sslMode,
    ssl_ca_path: sslCaPath,
    ssl_cert_path: sslCertPath,
    ssl_key_path: sslKeyPath,
    sqlite_file_path: sqliteFilePath,
    color,
  };

  const content = JSON.stringify([settings, port, sshLocalPort, password, forget]);
  const saved = useRef(content);
  const guard = useLeaveGuard({
    dirty: content !== saved.current,
    onClose,
    title: connection ? "Discard your changes?" : "Discard this connection?",
    description: name.trim() ? `What you typed for “${name.trim()}” isn't saved yet.` : "What you typed isn't saved yet.",
  });

  const errors: Partial<Record<ErrorField, string>> = {};
  if (!name.trim()) errors.name = "Give the connection a name to save it";
  if (!isSqlite) {
    if (!isPort(port)) errors.port = PORT_ERROR;
    if (useSshTunnel && !isPort(sshLocalPort)) errors.localPort = PORT_ERROR;
    if (useSsl && useSshTunnel && sslMode === "verify-full") {
      errors.sslMode = "Verify full can't be used with an SSH tunnel. Choose another one.";
    }
  }
  const shown = checked ? errors : {};

  const handleSave = async () => {
    if (saving) return;
    if (Object.keys(errors).length > 0) {
      setChecked(true);
      setTab(errors.name || errors.port ? "general" : errors.localPort ? "ssh" : "ssl");
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    setSaving(true);
    setSaveError(null);
    setPasswordError(null);
    try {
      const result = await saveConnection(savedId.current, settings, password, forget);
      savedId.current = result.id;
      if (result.passwordError !== null) {
        // The rest is saved
        saved.current = JSON.stringify([settings, port, sshLocalPort, "", false]);
        setTab("general");
        setPasswordError(
          `The connection is saved, but the keychain didn't ${password ? "take" : "forget"} its password: ${errorText(result.passwordError)}`,
        );
        return;
      }
      if (connection && useDbStore.getState().activePoolIds.has(connection.id)) {
        toast.success("Connection saved", {
          description: "Disconnect and connect again to use the new settings.",
        });
      }
      onClose();
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const failure = testResult && !testResult.success ? testResult.message : null;
  const portInput = (control: FieldControl, value: string, onChange: (value: string) => void) => (
    <Input
      {...control}
      inputMode="numeric"
      autoComplete="off"
      value={value}
      onChange={(e) => onChange(e.target.value.trim())}
      className="tabular-nums"
    />
  );

  const passwordField = credentialId ? (
    <Field label="Password">
      {() => (
        <div className="flex">
          <LinkedCredential
            credentialId={credentialId}
            field={credentialField || "password"}
            onUnlink={() => {
              setCredentialId("");
              setCredentialField("");
            }}
          />
        </div>
      )}
    </Field>
  ) : hasSavedPassword && !forget ? (
    <Field label="Password">
      {() => (
        <div className="flex h-9 items-center gap-2 rounded-xl bg-success-soft pr-1 pl-3 text-[13px]">
          <KeyRound className="size-4 shrink-0 text-success-ink" />
          <span className="flex-1 font-medium text-success-ink">Saved in the keychain</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 rounded-lg text-xs"
            aria-label="Forget the saved password"
            onClick={() => setForget(true)}
          >
            Forget
          </Button>
        </div>
      )}
    </Field>
  ) : (
    <Field
      label="Password"
      error={passwordError}
      hint={forget && (password ? "It replaces the saved one when you save." : "The saved password goes when you save.")}
      aside={
        forget && (
          <button
            type="button"
            className="rounded font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => {
              setForget(false);
              setPassword("");
            }}
          >
            Keep the saved one
          </button>
        )
      }
    >
      {(control) => (
        <PasswordInput
          {...control}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setPasswordError(null);
          }}
          placeholder="Password"
          className="pr-[184px]"
          actions={
            <button
              type="button"
              onClick={() => setPicking(true)}
              className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
            >
              <Link2 />
              Use a credential
            </button>
          }
        />
      )}
    </Field>
  );

  const general = (
    <div className="space-y-4">
      <ChoiceTiles label="Engine" value={engine} onChange={chooseEngine} options={ENGINES} />
      <div className="grid grid-cols-[1fr_190px] gap-3 max-[560px]:grid-cols-1">
        <Field label="Name" error={shown.name}>
          {(control) => (
            <Input {...control} value={name} onChange={(e) => setName(e.target.value)} placeholder="DB Production" autoFocus={!connection} />
          )}
        </Field>
        <Field label="Project" optional>
          {(control) => (
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger {...control} className="w-full">
                <SelectValue placeholder="No project" />
              </SelectTrigger>
              <SelectContent align="end" className="min-w-56">
                <SelectItem value={NONE} icon={<Plate icon={Minus} tone="neutral" className="size-6 rounded-lg" />}>
                  No project
                </SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id} icon={<Plate icon={Folder} className="size-6 rounded-lg" />}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-2">Color</span>
        <ColorDots value={color} onChange={setColor} colors={CONNECTION_COLORS} className="[&>button]:size-6" />
      </div>
      {isSqlite ? (
        <Field label="Database file" hint="A file needs no host, password, tunnel, or SSL.">
          {(control) => (
            <PathInput
              {...control}
              value={sqliteFilePath}
              onChange={(e) => setSqliteFilePath(e.target.value)}
              placeholder="/path/to/database.db"
              onBrowse={() =>
                void browse({ name: "SQLite", extensions: ["db", "sqlite", "sqlite3"] }, (path) => {
                  setSqliteFilePath(path);
                  if (!name) setName(path.split(/[\\/]/).pop() ?? "");
                })
              }
            />
          )}
        </Field>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_96px] gap-3">
            <Field label="Host">
              {(control) => <Input {...control} spellCheck={false} value={host} onChange={(e) => setHost(e.target.value)} />}
            </Field>
            <Field label="Port" error={shown.port}>
              {(control) => portInput(control, port, setPort)}
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Database">
              {(control) => (
                <Input
                  {...control}
                  spellCheck={false}
                  value={databaseName}
                  onChange={(e) => setDatabaseName(e.target.value)}
                  placeholder="myapp"
                />
              )}
            </Field>
            <Field label="Username">
              {(control) => (
                <div className="relative">
                  <UserRound className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    {...control}
                    spellCheck={false}
                    autoComplete="off"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="pl-9"
                  />
                </div>
              )}
            </Field>
          </div>
          {passwordField}
        </>
      )}
    </div>
  );

  const ssh = (
    <div>
      <SwitchRow
        label="Use an SSH tunnel"
        sub="The database is reached through one of your servers"
        checked={useSshTunnel}
        onChange={setUseSshTunnel}
      />
      <Collapse open={useSshTunnel}>
        <div className="space-y-4 pt-4">
          {servers?.length === 0 && (
            <Notice tone="blue" title="Add a server first">
              It then shows up in this list.
            </Notice>
          )}
          <div className="grid grid-cols-[1fr_120px] gap-3">
            {servers?.length !== 0 && (
              <Field
                label="SSH server"
                error={
                  servers && sshServerId !== NONE && !servers.some((s) => s.id === sshServerId)
                    ? "The server of this tunnel no longer exists. Choose another one."
                    : undefined
                }
              >
                {(control) => (
                  <Select value={sshServerId} onValueChange={setSshServerId}>
                    <SelectTrigger {...control} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE} icon={<Plate icon={Minus} tone="neutral" className="size-7 rounded-lg" />}>
                        No server chosen
                      </SelectItem>
                      {servers?.map((s) => (
                        <SelectItem
                          key={s.id}
                          value={s.id}
                          icon={<Plate icon={Server} className="size-7 rounded-lg" />}
                          sub={`${s.username}@${s.host}:${s.port}`}
                        >
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>
            )}
            <Field label="Local port" error={shown.localPort}>
              {(control) => portInput(control, sshLocalPort, setSshLocalPort)}
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">If this port is in use, a free one is picked.</p>
        </div>
      </Collapse>
    </div>
  );

  const ssl = (
    <div>
      <SwitchRow
        label="Use SSL and TLS"
        sub="Encrypts what travels between this computer and the database"
        checked={useSsl}
        onChange={setUseSsl}
      />
      <Collapse open={useSsl}>
        <div className="space-y-4 pt-4">
          <Field label="SSL mode" error={errors.sslMode}>
            {(control) => (
              <Select value={sslMode} onValueChange={setSslMode}>
                <SelectTrigger {...control} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="prefer" icon={LockOpen} sub="Encrypts when the server can">
                    Prefer
                  </SelectItem>
                  <SelectItem value="require" icon={Lock} sub="Always encrypts, doesn't check who answers">
                    Require
                  </SelectItem>
                  <SelectItem value="verify-ca" icon={ShieldCheck} sub="Also checks the certificate">
                    Verify CA
                  </SelectItem>
                  <SelectItem
                    value="verify-full"
                    icon={ShieldCheck}
                    disabled={useSshTunnel}
                    sub={`Also checks the host name${useSshTunnel ? ". Not with an SSH tunnel" : ""}`}
                  >
                    Verify full
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
          </Field>
          {certificate("CA certificate", sslCaPath, setSslCaPath)}
          {certificate("Client certificate", sslCertPath, setSslCertPath)}
          {certificate("Client key", sslKeyPath, setSslKeyPath)}
        </div>
      </Collapse>
    </div>
  );

  return (
    <Dialog open onOpenChange={(next) => !saving && guard.onOpenChange(next)}>
      <DialogContent
        size="lg"
        stay
        className="h-[632px]"
        onEscapeKeyDown={(e) => {
          if (!picking) return;
          e.preventDefault();
          if (chosenCredential) setChosenCredential(null);
          else setPicking(false);
        }}
      >
        <StepSlide step={picking ? 1 : 0} className="flex min-h-0 flex-1 flex-col">
          {picking ? (
            <CredentialPage
              purpose={`For the password of ${name.trim() || "this connection"}.`}
              backLabel="Back to the connection"
              height={FILL}
              chosenId={chosenCredential}
              onChoose={setChosenCredential}
              onLeave={() => {
                setChosenCredential(null);
                setPicking(false);
              }}
              onSelect={(credential, field) => {
                setCredentialId(credential.id);
                setCredentialField(field);
                setPassword("");
                setChosenCredential(null);
                setPicking(false);
              }}
            />
          ) : (
            <DialogForm ref={form} className="flex-1" onSubmit={() => void handleSave()}>
              <DialogHead
                lead={<AppTile name="database" className="size-10" />}
                title={connection ? "Edit connection" : "Add connection"}
                description={
                  connection
                    ? `${connection.name}, ${ENGINE_LABELS[engine] ?? engine}`
                    : isSqlite
                      ? "A SQLite file on this computer."
                      : "The password stays in the keychain of this computer."
                }
              />
              <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="min-h-0 flex-1 gap-0">
                {!isSqlite && (
                  <div className="shrink-0 px-6 pb-2">
                    <TabsList className="w-full bg-track shadow-none [&_[data-state=active]>span:first-child]:bg-card">
                      <TabsTrigger value="general">
                        <Database />
                        General
                      </TabsTrigger>
                      <TabsTrigger value="ssh">
                        <SquareTerminal />
                        SSH tunnel
                      </TabsTrigger>
                      <TabsTrigger value="ssl">
                        <ShieldCheck />
                        SSL and TLS
                      </TabsTrigger>
                    </TabsList>
                  </div>
                )}
                <DialogBody height={FILL}>
                  <NoticeSlot className="pb-4">
                    {saveError !== null ? (
                      <Notice title={connection ? "Couldn't save the connection" : "Couldn't add the connection"}>
                        {errorText(saveError)}
                      </Notice>
                    ) : failure !== null ? (
                      <Notice title={explainFailure(settings, failure).title} raw={failure} />
                    ) : null}
                  </NoticeSlot>
                  {isSqlite ? (
                    general
                  ) : (
                    <>
                      <TabsContent value="general" className="motion-page">{general}</TabsContent>
                      <TabsContent value="ssh" className="motion-page">{ssh}</TabsContent>
                      <TabsContent value="ssl" className="motion-page">{ssl}</TabsContent>
                    </>
                  )}
                </DialogBody>
              </Tabs>
              <DialogFoot
                left={
                  <TestConnectionButton
                    connectionId={forget ? undefined : connection?.id}
                    settings={settings}
                    password={password}
                    result={testResult}
                    onResult={setTestResult}
                  />
                }
              >
                <Button type="button" variant="ghost" onClick={guard.leave} disabled={saving}>
                  Cancel
                </Button>
                <Button type="submit" loading={saving}>
                  {saving ? "Saving" : connection ? "Save" : "Add connection"}
                </Button>
              </DialogFoot>
            </DialogForm>
          )}
        </StepSlide>
      </DialogContent>
    </Dialog>
  );
}

function SwitchRow({
  label,
  sub,
  checked,
  onChange,
}: {
  label: string;
  sub: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
        <span className="block text-xs font-normal text-muted-foreground">{sub}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
