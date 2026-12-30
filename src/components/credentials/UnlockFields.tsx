import { useEffect, useRef, useState } from "react";
import { ArrowRight, CircleAlert, Fingerprint, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapse, EASE_OUT } from "@/components/ui/motion";
import { cn } from "@/lib/utils";

/**
 * Touch ID when it is on, and the master password: in the lock screen, in the question, for
 * the browser, and in Quick Access. Without any store, because Quick Access has none.
 */
export function UnlockFields({
  hint,
  touchId,
  startWithTouchId,
  disabled,
  unlock,
  unlockWithTouchId,
  describe,
}: {
  hint?: string | null;
  touchId: boolean;
  /** Show the Touch ID question right away, when the user just asked to unlock */
  startWithTouchId?: boolean;
  disabled?: boolean;
  /** Both reject when the vault stays closed */
  unlock: (password: string) => Promise<unknown>;
  unlockWithTouchId: () => Promise<unknown>;
  /** The reason in words. Not asked for "CANCELLED". */
  describe: (err: unknown) => string;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState<"password" | "touchId" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  const fail = (text: string) => {
    setError(text);
    // Typing again replaces the wrong password
    input.current?.focus();
    input.current?.select();
    if (!text || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    frame.current?.animate?.(
      [0, -8, 8, -5, 5, 0].map((x) => ({ transform: `translateX(${x}px)` })),
      { duration: 300, easing: `cubic-bezier(${EASE_OUT.join()})` },
    );
  };

  const run = async (how: "password" | "touchId", open: () => Promise<unknown>) => {
    if (checking || disabled) return;
    setError("");
    setChecking(how);
    try {
      await open();
      setPassword("");
    } catch (err) {
      fail(err === "CANCELLED" ? "" : describe(err));
    } finally {
      setChecking(null);
    }
  };
  const useTouchId = () => run("touchId", unlockWithTouchId);

  const started = useRef(false);
  useEffect(() => {
    if (!startWithTouchId || !touchId || started.current) return;
    started.current = true;
    void useTouchId();
  });

  return (
    <form
      className="w-full"
      onSubmit={(e) => {
        e.preventDefault();
        if (!password) return fail("Enter your master password first.");
        void run("password", () => unlock(password));
      }}
    >
      {touchId && (
        <>
          <Button
            type="button"
            size="lg"
            className="h-12 w-full"
            loading={checking === "touchId"}
            disabled={disabled}
            onClick={() => void useTouchId()}
            autoFocus
          >
            <Fingerprint />
            {checking === "touchId" ? "Waiting for Touch ID" : "Unlock with Touch ID"}
          </Button>
          <p className="my-2.5 text-center text-xs text-muted-foreground">or use your master password</p>
        </>
      )}
      <div
        ref={frame}
        className={cn(
          "elev-raised flex h-12 items-center gap-3 rounded-full border border-input bg-card pr-1.5 pl-4 ring-ring/50 transition-[box-shadow,border-color] focus-within:border-ring focus-within:ring-[3px]",
          error && "border-destructive ring-destructive/30 focus-within:border-destructive",
        )}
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
          autoFocus={!touchId}
        />
        <Button
          type="submit"
          size="icon"
          variant={touchId ? "secondary" : "default"}
          loading={checking === "password"}
          disabled={disabled}
          aria-label={checking === "password" ? "Checking your password" : "Unlock vault"}
        >
          <ArrowRight />
        </Button>
      </div>
      <div className="mt-3 min-h-8 space-y-1 text-center text-xs">
        {checking === "password" && (
          <p role="status" className="text-ink-2">
            Checking your password
          </p>
        )}
        <Collapse open={!!error}>
          <p role="alert" className="flex items-center justify-center gap-1.5 font-medium text-danger-ink">
            <CircleAlert className="size-3.5 shrink-0" />
            {error}
          </p>
        </Collapse>
        {hint && <p className="text-muted-foreground">Hint: {hint}</p>}
      </div>
    </form>
  );
}
