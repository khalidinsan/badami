import { useRef, useState } from "react";
import { Database, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
} from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { showFirstError } from "@/components/ui/motion";
import { toastError } from "@/lib/errors";
import { useAppTabStore } from "@/stores/appTabStore";
import { useDbStore } from "@/stores/dbStore";
import { useLocalDevStore } from "@/stores/localDevStore";

function openDatabase(connectionId: string) {
  useDbStore.getState().setActiveConnection(connectionId);
  useDbStore.getState().setViewMode("connections");
  void useDbStore.getState().loadConnections();
  useAppTabStore.getState().openPath("/database");
}

/**
 * Adds the local MariaDB to Database. Tries an empty root password first and
 * asks only when that isn't accepted.
 */
export function RegisterMariaDbButton({ className, disabled }: { className?: string; disabled?: boolean }) {
  const busy = useLocalDevStore((s) => s.registerBusy);
  const registerMariaDb = useLocalDevStore((s) => s.registerMariaDb);
  const connectionId = useLocalDevStore((s) => s.settings.mariadb_connection_id);

  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const form = useRef<HTMLFormElement>(null);

  const register = async (typed: string) => {
    setError(undefined);
    const result = await registerMariaDb(typed);
    if (result.connectionId) {
      setAsking(false);
      setPassword("");
      toast.success("MariaDB is in Database", {
        description: result.passwordSaved ? "Password saved to the keychain" : "No password, so none was saved",
        action: { label: "Open", onClick: () => openDatabase(result.connectionId) },
      });
    } else if (asking) {
      setError(
        result.needsPassword || /access denied|1045/i.test(result.message)
          ? "MariaDB didn't accept this password"
          : result.message,
      );
      requestAnimationFrame(() => showFirstError(form.current));
    } else if (result.needsPassword) setAsking(true);
    else toastError("Couldn't add MariaDB to Database", result.message);
  };

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="xs"
          variant="secondary"
          disabled={disabled}
          loading={busy && !asking}
          onClick={() => void register("")}
        >
          <Database />
          {busy && !asking ? "Checking the login" : connectionId ? "Add to Database again" : "Add to Database"}
        </Button>
        {connectionId && (
          <Button size="xs" variant="ghost" onClick={() => openDatabase(connectionId)}>
            <ExternalLink />
            Open Database
          </Button>
        )}
      </div>

      {asking && (
        <Dialog open onOpenChange={(open) => !open && setAsking(false)}>
          <DialogContent size="md">
            <DialogForm
              ref={form}
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) void register(password);
              }}
            >
              <DialogHead
                lead={<AppTile name="database" className="size-10" />}
                title="MariaDB root password"
                description="It didn't accept an empty one. Kept only in your keychain."
              />
              <DialogBody>
                <Field
                  label="Password for root@127.0.0.1:3306"
                  error={error}
                  hint="Leave it empty to try again without one"
                >
                  {(c) => (
                    <PasswordInput
                      {...c}
                      autoFocus
                      autoComplete="off"
                      placeholder="Password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setError(undefined);
                      }}
                    />
                  )}
                </Field>
              </DialogBody>
              <DialogFoot>
                <Button type="button" variant="ghost" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy}>
                  {busy ? "Checking the login" : "Add to Database"}
                </Button>
              </DialogFoot>
            </DialogForm>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
