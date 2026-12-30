import { useState, useEffect, useId, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { cn } from "@/lib/utils";
import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import type { ServerCredentialRow } from "@/types/db";
import type { ServerProtocol, ServerEnvironment, AuthType } from "@/types/server";
import { ENVIRONMENT_LABELS } from "@/types/server";
import { useServerStore } from "@/stores/serverStore";
import * as projectQueries from "@/db/queries/projects";
import type { ProjectRow } from "@/types/db";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { useCredentials } from "@/hooks/useCredentials";
import { useVault } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { testServerLogin } from "@/lib/serverConnect";
import {
  findProblem,
  initialSettings,
  protocolChange,
  storeServerSecret,
  toServerRow,
  type ServerSettings,
} from "@/lib/serverSettings";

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

export function ServerForm({
  open: isOpen,
  onOpenChange,
  projectId = null,
  server = null,
}: ServerFormProps) {
  const { createServer, updateServer, pemKeys, pemKeysError, loadPemKeys } = useServerStore();

  const [form, setForm] = useState(() => initialSettings(server, projectId));
  /** Counts edits, to drop the result of a connection test */
  const [revision, setRevision] = useState(0);
  const pristineRef = useRef(form);
  /** Added by this form, but its password could not be stored. Saving again updates it. */
  const [added, setAdded] = useState<ServerCredentialRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const { credentials: allCredentials, error: credentialsError, reload: loadCredentials } = useCredentials();
  const vaultLocked = !useVault().isOpen;
  const credentials = allCredentials.filter((c) => c.type === "server_access" && !c.damaged);
  const existing = server ?? added;
  const id = useId();

  const change = (values: Partial<ServerSettings>) => {
    setForm((prev) => ({ ...prev, ...values }));
    setRevision((r) => r + 1);
    setError(null);
  };

  useEffect(() => {
    if (!isOpen) return;
    const values = initialSettings(server, projectId);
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
    void loadCredentials();
  }, [isOpen, form.authType, loadCredentials]);

  const handleProtocolChange = (protocol: ServerProtocol) => change(protocolChange(form, protocol));

  const handleBrowsePem = async () => {
    try {
      const selected = await open({
        title: "Choose a private key file",
        filters: [{ name: "Key Files", extensions: ["pem", "key", "ppk"] }],
      });
      if (selected) change({ pemFilePath: selected });
    } catch (err) {
      toastError("Couldn't choose a key file", err);
    }
  };

  const handleTest = async () => {
    const row = toServerRow(form);
    await testServerLogin({ ...row, id: existing?.id ?? "", name: row.name || row.host }, form);
  };

  const problem = findProblem(form);
  const missing = form.name.trim() ? problem : "Enter a name.";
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
    if (missing) {
      setError(missing);
      return;
    }
    setSaving(true);
    setError(null);
    let saved = existing;
    try {
      if (saved) {
        await updateServer(saved.id, toServerRow(form));
      } else {
        saved = await createServer(toServerRow(form));
        setAdded(saved);
      }
    } catch (err) {
      setError(`The server wasn't saved: ${errorText(err)}`);
      setSaving(false);
      return;
    }

    try {
      await storeServerSecret(saved.id, form);
    } catch (err) {
      const secret = form.authType === "password" ? "password" : "passphrase";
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
          <DialogTitle>{existing ? "Edit server" : "Add server"}</DialogTitle>
          <DialogDescription>
            {existing
              ? "Open sessions use the changes the next time they connect."
              : "Badami keeps the password in your system's keychain."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Name */}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`} className="text-[13px]">Name</Label>
            <Input
              id={`${id}-name`}
              value={form.name}
              onChange={(e) => change({ name: e.target.value })}
              placeholder="Production"
            />
          </div>

          {/* Project (only in global context, no projectId prop) */}
          {!projectId && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-project`} className="text-[13px]">Project (optional)</Label>
              <Select
                value={form.projectId ?? "__none__"}
                onValueChange={(v) => change({ projectId: v === "__none__" ? null : v })}
              >
                <SelectTrigger id={`${id}-project`} className="w-full">
                  <SelectValue placeholder="No project" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No project</SelectItem>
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
              <Label htmlFor={`${id}-environment`} className="text-[13px]">Environment</Label>
              <Select value={form.environment} onValueChange={(v) => change({ environment: v as ServerEnvironment })}>
                <SelectTrigger id={`${id}-environment`} className="w-full">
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
              <Label className="text-[13px]">Color</Label>
              <div className="flex h-9 flex-wrap items-center gap-[5px]">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={cn(
                      "size-5 rounded-full ring-offset-2 ring-offset-card outline-none transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring active:scale-95",
                      form.color === c && "ring-2 ring-foreground",
                    )}
                    style={{ backgroundColor: c }}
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
              <Label htmlFor={`${id}-protocol`} className="text-[13px]">Protocol</Label>
              <Select value={form.protocol} onValueChange={(v) => handleProtocolChange(v as ServerProtocol)}>
                <SelectTrigger id={`${id}-protocol`} className="w-full">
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
              <Label htmlFor={`${id}-host`} className="text-[13px]">Host</Label>
              <Input
                id={`${id}-host`}
                value={form.host}
                onChange={(e) => change({ host: e.target.value })}
                placeholder="192.168.1.1 or domain.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-port`} className="text-[13px]">Port</Label>
              <Input
                id={`${id}-port`}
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
            <Label htmlFor={`${id}-username`} className="text-[13px]">User name</Label>
            <Input
              id={`${id}-username`}
              value={form.username}
              onChange={(e) => change({ username: e.target.value })}
              placeholder="root"
            />
          </div>

          {/* Auth Type */}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-auth`} className="text-[13px]">Sign in with</Label>
            <Select value={form.authType} onValueChange={(v) => change({ authType: v as AuthType })}>
              <SelectTrigger id={`${id}-auth`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="password">Password</SelectItem>
                {form.protocol === "ssh" && (
                  <>
                    <SelectItem value="pem_file">Private key file</SelectItem>
                    <SelectItem value="pem_saved">Saved key</SelectItem>
                    <SelectItem value="pem_passphrase">Private key with passphrase</SelectItem>
                    <SelectItem value="credential">Credential</SelectItem>
                  </>
                )}
              </SelectContent>
            </Select>
          </div>

          {/* Auth fields */}
          {form.authType === "password" && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-password`} className="text-[13px]">Password</Label>
              <Input
                id={`${id}-password`}
                type="password"
                value={form.password}
                onChange={(e) => change({ password: e.target.value })}
                placeholder={existing ? "Leave empty to keep the saved one" : "Password on the server"}
              />
            </div>
          )}

          {(form.authType === "pem_file" || form.authType === "pem_passphrase") && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-pem-file`} className="text-[13px]">Private key file</Label>
              <div className="flex gap-2">
                <Input
                  id={`${id}-pem-file`}
                  value={form.pemFilePath}
                  onChange={(e) => change({ pemFilePath: e.target.value })}
                  placeholder="/path/to/key.pem"
                  className="flex-1"
                  readOnly
                />
                <Button type="button" variant="outline" onClick={handleBrowsePem}>
                  Browse
                </Button>
              </div>
            </div>
          )}

          {form.authType === "pem_saved" && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-pem-saved`} className="text-[13px]">Saved key</Label>
              <Select
                value={form.pemKeyId ?? ""}
                onValueChange={(v) => change({ pemKeyId: v || null })}
              >
                <SelectTrigger id={`${id}-pem-saved`} className="w-full">
                  <SelectValue placeholder="Choose a saved key" />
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
              <Label htmlFor={`${id}-passphrase`} className="text-[13px]">Passphrase</Label>
              <Input
                id={`${id}-passphrase`}
                type="password"
                value={form.passphrase}
                onChange={(e) => change({ passphrase: e.target.value })}
                placeholder={existing ? "Leave empty to keep the saved one" : "Passphrase of the key"}
              />
            </div>
          )}

          {form.authType === "credential" && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-credential`} className="text-[13px]">Credential</Label>
              {vaultLocked ? (
                <VaultLocked
                  text={
                    form.credentialId
                      ? "A credential is chosen. Its name shows when the vault is open."
                      : "Your credentials are locked."
                  }
                  reason="Unlock the vault to see and choose credentials."
                />
              ) : (
              <Select
                value={form.credentialId ?? "__none__"}
                onValueChange={(v) => change({ credentialId: v === "__none__" ? null : v })}
              >
                <SelectTrigger id={`${id}-credential`} className="w-full">
                  <SelectValue placeholder="Choose a credential" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Choose a credential</SelectItem>
                  {form.credentialId && !credentials.some((c) => c.id === form.credentialId) && (
                    <SelectItem value={form.credentialId}>The present credential</SelectItem>
                  )}
                  {credentials.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{c.service_name ? `, ${c.service_name}` : ""}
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
              )}
            </div>
          )}

          {/* Initial Directory */}
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-directory`} className="text-[13px]">Start folder</Label>
            <Input
              id={`${id}-directory`}
              value={form.initialDirectory}
              onChange={(e) => change({ initialDirectory: e.target.value })}
              placeholder="/var/www/html"
            />
          </div>

          {/* Test Connection */}
          <TestConnectionButton
            key={revision}
            server={{ name: form.name.trim() || form.host.trim(), host: form.host.trim(), port: form.port }}
            onTest={handleTest}
            disabled={saving || problem !== null || needsPassword}
            hint={problem ?? (needsPassword ? "Enter the password to test the connection." : null)}
          />

          {error && (
            <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-[13px] break-words text-danger-ink">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="sticky -bottom-6 -mx-[23px] -mb-[23px] bg-card px-[23px] pt-3 pb-5">
          <Button variant="outline" onClick={() => void handleClose(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} loading={saving}>
            {saving ? "Saving" : existing ? "Save changes" : "Add server"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
