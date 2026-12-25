import { useState, useEffect, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TestConnectionButton } from "./TestConnectionButton";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import type { ServerCredentialRow } from "@/types/db";
import type {
  ServerProtocol,
  ServerEnvironment,
  AuthType,
} from "@/types/server";
import {
  DEFAULT_PORTS,
  ENVIRONMENT_LABELS,
} from "@/types/server";
import { useServerStore } from "@/stores/serverStore";
import * as projectQueries from "@/db/queries/projects";
import * as credentialQueries from "@/db/queries/credentials";
import type { ProjectRow, CredentialRow } from "@/types/db";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { resolveFtpPassword, resolveServerAuth } from "@/lib/serverAuth";

const COLORS = [
  "#ef4444", "#f97316", "#f59e0b", "#22c55e",
  "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#6b7280",
];

interface ServerFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: string | null;
  server?: ServerCredentialRow | null;
}

interface FormValues {
  name: string;
  environment: ServerEnvironment;
  color: string;
  protocol: ServerProtocol;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  password: string;
  pemKeyId: string | null;
  pemFilePath: string;
  passphrase: string;
  initialDirectory: string;
  projectId: string | null;
  credentialId: string | null;
}

function initialValues(server: ServerCredentialRow | null, projectId: string | null): FormValues {
  return {
    name: server?.name ?? "",
    environment: (server?.environment as ServerEnvironment) ?? "development",
    color: server ? (server.color ?? "#6b7280") : "#3b82f6",
    protocol: (server?.protocol as ServerProtocol) ?? "ssh",
    host: server?.host ?? "",
    port: server?.port ?? DEFAULT_PORTS.ssh,
    username: server?.username ?? "",
    authType: (server?.auth_type as AuthType) ?? "password",
    password: "",
    pemKeyId: server?.pem_key_id ?? null,
    pemFilePath: server?.pem_file_path ?? "",
    passphrase: "",
    initialDirectory: server?.initial_directory ?? "/",
    projectId: server ? server.project_id : projectId,
    credentialId: server?.credential_id ?? null,
  };
}

/** What is missing to connect, or null. */
function findProblem(form: FormValues): string | null {
  if (!form.host.trim()) return "Enter a host.";
  if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) {
    return "Enter a port from 1 to 65535.";
  }
  if (!form.username.trim()) return "Enter a username.";
  switch (form.authType) {
    case "pem_file":
    case "pem_passphrase":
      return form.pemFilePath ? null : "Choose a PEM key file.";
    case "pem_saved":
      return form.pemKeyId ? null : "Choose a saved PEM key.";
    case "credential":
      return form.credentialId ? null : "Choose a credential.";
    default:
      return null;
  }
}

/** The form as columns of the server row. Passwords go to the keychain. */
function toRow(form: FormValues) {
  const { authType } = form;
  return {
    project_id: form.projectId,
    name: form.name.trim(),
    environment: form.environment,
    color: form.color,
    protocol: form.protocol,
    host: form.host.trim(),
    port: form.port,
    username: form.username.trim(),
    auth_type: authType,
    pem_key_id: authType === "pem_saved" ? form.pemKeyId : null,
    pem_file_path: authType === "pem_file" || authType === "pem_passphrase" ? form.pemFilePath : null,
    credential_id: authType === "credential" ? form.credentialId : null,
    initial_directory: form.initialDirectory.trim() || "/",
  };
}

export function ServerForm({
  open: isOpen,
  onOpenChange,
  projectId = null,
  server = null,
}: ServerFormProps) {
  const { createServer, updateServer, pemKeys, pemKeysError, loadPemKeys } = useServerStore();

  const [form, setForm] = useState(() => initialValues(server, projectId));
  /** Counts edits, to drop the result of a connection test */
  const [revision, setRevision] = useState(0);
  const pristineRef = useRef(form);
  /** Added by this form, but its password could not be stored. Saving again updates it. */
  const [added, setAdded] = useState<ServerCredentialRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [credentials, setCredentials] = useState<CredentialRow[]>([]);
  const [credentialsError, setCredentialsError] = useState<unknown>(null);
  const existing = server ?? added;

  const change = (values: Partial<FormValues>) => {
    setForm((prev) => ({ ...prev, ...values }));
    setRevision((r) => r + 1);
  };

  useEffect(() => {
    if (!isOpen) return;
    const values = initialValues(server, projectId);
    pristineRef.current = values;
    setForm(values);
    setRevision((r) => r + 1);
    setAdded(null);
    setError(null);
    loadPemKeys();
    // Projects for the project picker (only in global context)
    if (!projectId) {
      projectQueries
        .getProjects()
        .then(setProjects)
        .catch((err) => toastError("Couldn't load the projects", err));
    }
  }, [isOpen, server, projectId, loadPemKeys]);

  // Load credentials when auth type = credential
  useEffect(() => {
    if (!isOpen || form.authType !== "credential") return;
    let current = true;
    setCredentialsError(null);
    credentialQueries
      .getAllCredentials()
      .then((all) => {
        if (current) setCredentials(all.filter((c) => c.type === "server_access"));
      })
      .catch((err) => {
        if (current) setCredentialsError(err);
      });
    return () => {
      current = false;
    };
  }, [isOpen, form.authType]);

  const handleProtocolChange = (protocol: ServerProtocol) => {
    change({
      protocol,
      // Keep a port the user chose
      ...(form.port === DEFAULT_PORTS[form.protocol] && { port: DEFAULT_PORTS[protocol] }),
      ...(protocol !== "ssh" && { authType: "password" as const }),
    });
  };

  const handleBrowsePem = async () => {
    try {
      const selected = await open({
        title: "Select PEM Key File",
        filters: [{ name: "Key Files", extensions: ["pem", "key", "ppk"] }],
      });
      if (selected) change({ pemFilePath: selected });
    } catch (err) {
      toastError("Couldn't choose a key file", err);
    }
  };

  const handleTest = async () => {
    const row = { id: existing?.id ?? "", ...toRow(form) };
    const target = { host: row.host, port: row.port, username: row.username };
    if (form.protocol === "ssh") {
      const auth = await resolveServerAuth({ ...row, name: row.name || row.host }, form);
      await invoke("test_server_connection", { ...target, ...auth });
    } else {
      const password = form.password || (existing ? await resolveFtpPassword(existing.id) : "");
      await invoke("test_ftp_connection", {
        ...target,
        password,
        useTls: form.protocol === "ftps",
      });
    }
  };

  const problem = findProblem(form);
  // A new server has no saved password to test with. FTP can be anonymous.
  const needsPassword =
    !existing && form.protocol === "ssh" && form.authType === "password" && !form.password;

  const handleClose = async (nextOpen: boolean) => {
    if (nextOpen || saving) return;
    const dirty = JSON.stringify(form) !== JSON.stringify(pristineRef.current);
    if (
      dirty &&
      !(await confirmAction({
        title: added ? "Close without storing the password?" : "Discard your changes?",
        description: added
          ? "The server was added, but you need to enter its password again before you can connect."
          : "What you entered in this form will be lost.",
        confirmLabel: added ? "Close" : "Discard",
        cancelLabel: "Keep editing",
        destructive: true,
      }))
    ) {
      return;
    }
    onOpenChange(false);
  };

  const handleSubmit = async () => {
    if (saving) return;
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    let saved = existing;
    try {
      if (saved) {
        await updateServer(saved.id, toRow(form));
      } else {
        saved = await createServer(toRow(form));
        setAdded(saved);
      }
    } catch (err) {
      setError(`The server wasn't saved: ${errorText(err)}`);
      setSaving(false);
      return;
    }

    let secret = "password";
    try {
      if (form.password && form.authType === "password") {
        await invoke("save_server_password", { serverId: saved.id, password: form.password });
      }
      if (form.passphrase && form.authType === "pem_passphrase") {
        secret = "passphrase";
        await invoke("save_server_passphrase", { serverId: saved.id, passphrase: form.passphrase });
      }
    } catch (err) {
      setError(
        `The server was saved, but its ${secret} wasn't stored: ${errorText(err)} Save again to retry.`,
      );
      setSaving(false);
      return;
    }
    setSaving(false);
    toast.success(server ? "Server updated" : "Server added");
    onOpenChange(false);
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleClose}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? "Edit Server" : "Add Server"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Name */}
          <div className="space-y-1.5">
            <Label className="text-xs">Name</Label>
            <Input
              value={form.name}
              onChange={(e) => change({ name: e.target.value })}
              placeholder="e.g. Production, Staging"
            />
          </div>

          {/* Project (only in global context — no projectId prop) */}
          {!projectId && (
            <div className="space-y-1.5">
              <Label className="text-xs">Project (optional)</Label>
              <Select
                value={form.projectId ?? "__none__"}
                onValueChange={(v) => change({ projectId: v === "__none__" ? null : v })}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="No project (global)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No project (global)</SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Environment + Color */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Environment</Label>
              <Select value={form.environment} onValueChange={(v) => change({ environment: v as ServerEnvironment })}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.entries(ENVIRONMENT_LABELS) as [ServerEnvironment, string][]).map(
                    ([val, label]) => (
                      <SelectItem key={val} value={val}>
                        {label}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Color</Label>
              <div className="flex flex-wrap gap-1.5">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="h-6 w-6 rounded-full border-2 transition-all"
                    style={{
                      backgroundColor: c,
                      borderColor: form.color === c ? "white" : "transparent",
                      boxShadow: form.color === c ? `0 0 0 2px ${c}` : "none",
                    }}
                    aria-label={`Color ${c}`}
                    aria-pressed={form.color === c}
                    onClick={() => change({ color: c })}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Protocol + Host + Port */}
          <div className="grid grid-cols-[120px_1fr_80px] gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Protocol</Label>
              <Select value={form.protocol} onValueChange={(v) => handleProtocolChange(v as ServerProtocol)}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ssh">SSH</SelectItem>
                  <SelectItem value="ftp">FTP</SelectItem>
                  <SelectItem value="ftps">FTPS</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Host</Label>
              <Input
                value={form.host}
                onChange={(e) => change({ host: e.target.value })}
                placeholder="192.168.1.1 or domain.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Port</Label>
              <Input
                type="number"
                value={form.port || ""}
                onChange={(e) => change({ port: Number(e.target.value) })}
                min={1}
                max={65535}
              />
            </div>
          </div>

          {/* Username */}
          <div className="space-y-1.5">
            <Label className="text-xs">Username</Label>
            <Input
              value={form.username}
              onChange={(e) => change({ username: e.target.value })}
              placeholder="root"
            />
          </div>

          {/* Auth Type */}
          <div className="space-y-1.5">
            <Label className="text-xs">Authentication</Label>
            <Select value={form.authType} onValueChange={(v) => change({ authType: v as AuthType })}>
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="password">Password</SelectItem>
                {form.protocol === "ssh" && (
                  <>
                    <SelectItem value="pem_file">PEM Key File</SelectItem>
                    <SelectItem value="pem_saved">Saved PEM Key</SelectItem>
                    <SelectItem value="pem_passphrase">PEM Key + Passphrase</SelectItem>
                    <SelectItem value="credential">From Credential Manager</SelectItem>
                  </>
                )}
              </SelectContent>
            </Select>
          </div>

          {/* Auth fields */}
          {form.authType === "password" && (
            <div className="space-y-1.5">
              <Label className="text-xs">Password</Label>
              <Input
                type="password"
                value={form.password}
                onChange={(e) => change({ password: e.target.value })}
                placeholder={existing ? "Leave empty to keep the saved one" : "Enter password"}
              />
            </div>
          )}

          {(form.authType === "pem_file" || form.authType === "pem_passphrase") && (
            <div className="space-y-1.5">
              <Label className="text-xs">PEM Key File</Label>
              <div className="flex gap-2">
                <Input
                  value={form.pemFilePath}
                  onChange={(e) => change({ pemFilePath: e.target.value })}
                  placeholder="/path/to/key.pem"
                  className="flex-1"
                  readOnly
                />
                <Button type="button" variant="outline" size="sm" onClick={handleBrowsePem}>
                  Browse
                </Button>
              </div>
            </div>
          )}

          {form.authType === "pem_saved" && (
            <div className="space-y-1.5">
              <Label className="text-xs">Saved PEM Key</Label>
              <Select
                value={form.pemKeyId ?? ""}
                onValueChange={(v) => change({ pemKeyId: v || null })}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Select a saved key..." />
                </SelectTrigger>
                <SelectContent>
                  {pemKeys.map((k) => (
                    <SelectItem key={k.id} value={k.id}>
                      {k.alias}
                    </SelectItem>
                  ))}
                  {pemKeys.length === 0 && (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">
                      {pemKeysError
                        ? `Couldn't load the saved keys: ${errorText(pemKeysError)}`
                        : "No saved keys. Import one from Settings."}
                    </div>
                  )}
                </SelectContent>
              </Select>
            </div>
          )}

          {form.authType === "pem_passphrase" && (
            <div className="space-y-1.5">
              <Label className="text-xs">Passphrase</Label>
              <Input
                type="password"
                value={form.passphrase}
                onChange={(e) => change({ passphrase: e.target.value })}
                placeholder={existing ? "Leave empty to keep the saved one" : "Enter passphrase for the PEM key"}
              />
            </div>
          )}

          {form.authType === "credential" && (
            <div className="space-y-1.5">
              <Label className="text-xs">Credential (Server Access)</Label>
              <Select
                value={form.credentialId ?? "__none__"}
                onValueChange={(v) => change({ credentialId: v === "__none__" ? null : v })}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Select credential..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select credential...</SelectItem>
                  {credentials.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{c.service_name ? ` — ${c.service_name}` : ""}
                    </SelectItem>
                  ))}
                  {credentials.length === 0 && (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">
                      {credentialsError
                        ? `Couldn't load the credentials: ${errorText(credentialsError)}`
                        : "No server access credentials yet. Create one in Credentials first."}
                    </div>
                  )}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Initial Directory */}
          <div className="space-y-1.5">
            <Label className="text-xs">Initial Directory</Label>
            <Input
              value={form.initialDirectory}
              onChange={(e) => change({ initialDirectory: e.target.value })}
              placeholder="/var/www/html"
            />
          </div>

          {/* Test Connection */}
          <TestConnectionButton
            key={revision}
            onTest={handleTest}
            disabled={saving || problem !== null || needsPassword}
          />

          {error && (
            <p role="alert" className="break-words text-xs text-destructive">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => void handleClose(false)} disabled={saving}>
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={saving || !form.name.trim() || !form.host.trim() || !form.username.trim()}
          >
            {saving ? "Saving..." : existing ? "Save Changes" : "Add Server"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
