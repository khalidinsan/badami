import { useState } from "react";
import { Database, ExternalLink, Eye, EyeOff } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLocalDevStore } from "@/stores/localDevStore";
import { useDbStore } from "@/stores/dbStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { DEFAULT_LOCAL_DEV_SETTINGS } from "@/types/localDev";

interface RegisterMariaDbButtonProps {
  /** Compact size for ServiceCard */
  compact?: boolean;
  className?: string;
  /** Show only when MariaDB appears healthy; parent may gate visibility */
  disabled?: boolean;
}

/**
 * Register local MariaDB as a Database connection (keychain-aware).
 * Probe empty root password first; prompt only if needed.
 */
export function RegisterMariaDbButton({
  compact = false,
  className,
  disabled = false,
}: RegisterMariaDbButtonProps) {
  const registerBusy = useLocalDevStore((s) => s.registerBusy);
  const registerMariaDb = useLocalDevStore((s) => s.registerMariaDb);
  const settings = useLocalDevStore((s) => s.settings);

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [lastConnectionId, setLastConnectionId] = useState<string | null>(
    () =>
      settings.mariadb_connection_id ||
      DEFAULT_LOCAL_DEV_SETTINGS.mariadb_connection_id ||
      null,
  );

  const alreadyRegistered = !!(
    settings.mariadb_connection_id || lastConnectionId
  );

  const openDatabase = (connectionId: string) => {
    useDbStore.getState().setActiveConnection(connectionId);
    useDbStore.getState().setViewMode("connections");
    void useDbStore.getState().loadConnections();
    useAppTabStore.getState().openPath("/database");
  };

  const runRegister = async (pwd: string) => {
    const result = await registerMariaDb(pwd);
    if (!result) return;
    if (result.connectionId) {
      setLastConnectionId(result.connectionId);
      setPasswordOpen(false);
      setPassword("");
    } else if (result.needsPassword) {
      setPasswordOpen(true);
    }
  };

  return (
    <>
      <div className={className}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size={compact ? "xs" : "sm"}
            variant={compact ? "secondary" : "default"}
            disabled={disabled}
            loading={registerBusy}
            onClick={() => void runRegister("")}
          >
            <Database />
            {registerBusy
              ? "Checking the login"
              : alreadyRegistered
                ? "Add to Database again"
                : "Add to Database"}
          </Button>
          {alreadyRegistered && (settings.mariadb_connection_id || lastConnectionId) && (
            <Button
              size={compact ? "xs" : "sm"}
              variant="ghost"
              onClick={() =>
                openDatabase(
                  settings.mariadb_connection_id || lastConnectionId || "",
                )
              }
            >
              <ExternalLink />
              Open Database
            </Button>
          )}
        </div>
      </div>

      <Dialog open={passwordOpen} onOpenChange={setPasswordOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>MariaDB root password</DialogTitle>
            <DialogDescription>
              MariaDB didn&apos;t accept an empty password. Enter the password of{" "}
              <span className="font-mono">root@127.0.0.1:3306</span>. It is stored only in your
              keychain.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="mariadb-root-password">Password</Label>
            <div className="relative">
              <Input
                id="mariadb-root-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pr-9"
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && password) {
                    void runRegister(password);
                  }
                }}
              />
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? (
                  <EyeOff className="size-4" />
                ) : (
                  <Eye className="size-4" />
                )}
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              Leave it empty to try again without a password.
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPasswordOpen(false)}>
              Cancel
            </Button>
            <Button loading={registerBusy} onClick={() => void runRegister(password)}>
              {registerBusy ? "Checking the login" : "Add to Database"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Optional: clear keychain entry for a connection (not used in happy path). */
export async function deleteMariaDbKeychain(connectionId: string): Promise<void> {
  await invoke("delete_db_password", { connectionId }).catch(() => {});
}
