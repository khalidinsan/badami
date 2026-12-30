import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, CircleAlert, Fingerprint, Lock } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { quickAccess } from "./api";

interface BiometricStatus {
  available: boolean;
  enabled: boolean;
}

/** Unlock the vault right in the small window. */
export function QuickUnlock({ hint, onUnlocked }: { hint: string | null; onUnlocked: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [touchId, setTouchId] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    invoke<BiometricStatus>("vault_biometric_status").then(
      (status) => setTouchId(status.available && status.enabled),
      () => setTouchId(false),
    );
  }, []);

  const unlock = async () => {
    if (checking) return;
    if (!password) {
      setError("Enter your master password first.");
      return;
    }
    setError("");
    setChecking(true);
    try {
      await invoke("vault_unlock", { password });
      onUnlocked();
    } catch (err) {
      const text = errorText(err);
      setError(text === "WRONG_PASSWORD" ? "Wrong password. Try again." : text);
      setChecking(false);
      input.current?.focus();
      // Typing again replaces the wrong password
      input.current?.select();
    }
  };

  const unlockWithTouchId = async () => {
    setError("");
    setChecking(true);
    try {
      // The question of macOS takes the keyboard, which would close this window
      await quickAccess.hold(true);
      await invoke("vault_biometric_unlock");
      onUnlocked();
    } catch (err) {
      const text = errorText(err);
      if (text === "TOUCH_ID_OFF") {
        setTouchId(false);
        setError("Touch ID was turned off after a change. Enter your master password.");
      } else if (text !== "CANCELLED") {
        setError(text);
      }
      setChecking(false);
    } finally {
      await quickAccess.hold(false).catch(() => {});
      input.current?.focus();
    }
  };

  return (
    <form
      className="flex h-full flex-col items-center justify-center px-8 text-center"
      onSubmit={(e) => {
        e.preventDefault();
        void unlock();
      }}
    >
      <Art name="vault" className="size-28" />
      <h1 className="mt-2 font-display text-xl font-bold">Your vault is locked</h1>
      <p className="mt-1 text-[13px] text-ink-2">Unlock it to find your logins</p>
      <div className="elev-raised mt-5 flex h-12 w-full max-w-[340px] items-center gap-3 rounded-full bg-card pr-1.5 pl-4 ring-ring/50 transition-shadow focus-within:ring-[3px]">
        <Lock className="size-4 shrink-0 text-ink-2" />
        <input
          ref={input}
          type="password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError("");
          }}
          aria-label="Master password"
          aria-invalid={!!error}
          aria-describedby="unlock-note"
          placeholder="Master password"
          readOnly={checking}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <Button
          type="submit"
          size="icon"
          loading={checking}
          aria-label={checking ? "Unlocking" : "Unlock vault"}
          title="Unlock vault"
        >
          <ArrowRight />
        </Button>
      </div>
      {touchId && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="mt-3"
          disabled={checking}
          onClick={() => void unlockWithTouchId()}
        >
          <Fingerprint />
          Use Touch ID
        </Button>
      )}
      <div id="unlock-note" className="mt-3 min-h-9 space-y-1 text-xs">
        {checking && (
          <p role="status" className="text-ink-2">
            Unlocking
          </p>
        )}
        {error && (
          <p role="alert" className="flex items-center justify-center gap-1.5 font-medium text-danger-ink">
            <CircleAlert className="size-3.5 shrink-0" />
            {error}
          </p>
        )}
        {hint && <p className="text-muted-foreground">Hint: {hint}</p>}
      </div>
    </form>
  );
}
