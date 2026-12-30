import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, CircleAlert, Fingerprint, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { useCredentialStore } from "@/stores/credentialStore";

interface UnlockFormProps {
  /** Show the Touch ID question right away, when the user just asked to unlock */
  startWithTouchId?: boolean;
  disabled?: boolean;
}

/** Touch ID when it is on, and the master password. */
export function UnlockForm({ startWithTouchId, disabled }: UnlockFormProps) {
  const { vaultConfig, touchIdReady } = useVault();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState<"password" | "touchId" | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const run = async (how: "password" | "touchId", unlock: () => Promise<void>) => {
    if (checking || disabled) return;
    setError("");
    setChecking(how);
    try {
      await unlock();
      setPassword("");
    } catch (err) {
      if (err !== "CANCELLED") setError(vaultErrorText(err));
      // Typing again replaces the wrong password
      input.current?.focus();
      input.current?.select();
    } finally {
      setChecking(null);
    }
  };
  const { unlockVault, unlockWithTouchId } = useCredentialStore.getState();
  const useTouchId = () => run("touchId", unlockWithTouchId);

  const started = useRef(false);
  useEffect(() => {
    if (!startWithTouchId || !touchIdReady || started.current) return;
    started.current = true;
    void useTouchId();
  });

  return (
    <form
      className="w-full"
      onSubmit={(e) => {
        e.preventDefault();
        if (!password) {
          setError("Enter your master password first.");
          input.current?.focus();
          return;
        }
        void run("password", () => unlockVault(password));
      }}
    >
      {touchIdReady && (
        <>
          <Button
            type="button"
            size="lg"
            className="w-full"
            loading={checking === "touchId"}
            disabled={disabled}
            onClick={useTouchId}
            autoFocus
          >
            <Fingerprint />
            {checking === "touchId" ? "Waiting for Touch ID" : "Unlock with Touch ID"}
          </Button>
          <p className="my-2.5 text-center text-xs text-muted-foreground">or use your master password</p>
        </>
      )}
      <motion.div
        animate={error ? { x: [0, -8, 8, -5, 5, 0] } : { x: 0 }}
        transition={{ duration: 0.3 }}
        className="elev-raised flex h-12 items-center gap-3 rounded-full bg-card pr-1.5 pl-4 ring-ring/50 transition-shadow focus-within:ring-[3px]"
      >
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
          placeholder="Master password"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          readOnly={!!checking || disabled}
          autoFocus={!touchIdReady}
        />
        <Button
          type="submit"
          size="icon"
          variant={touchIdReady ? "secondary" : "default"}
          loading={checking === "password"}
          disabled={disabled}
          aria-label={checking === "password" ? "Checking your password" : "Unlock vault"}
          title="Unlock vault"
        >
          <ArrowRight />
        </Button>
      </motion.div>
      <div className="mt-3 min-h-10 space-y-1 text-center text-xs">
        {checking === "password" && (
          <p role="status" className="text-ink-2">
            Checking your password
          </p>
        )}
        {error && (
          <p role="alert" className="flex items-center justify-center gap-1.5 font-medium text-danger-ink">
            <CircleAlert className="size-3.5 shrink-0" />
            {error}
          </p>
        )}
        {vaultConfig?.password_hint && (
          <p className="text-muted-foreground">Hint: {vaultConfig.password_hint}</p>
        )}
      </div>
    </form>
  );
}
