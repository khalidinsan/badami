import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Wifi } from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { explainConnectionError, type ConnectionProblem } from "@/lib/serverConnect";
import { formatClock, useNow } from "./session/useNow";

interface TestConnectionButtonProps {
  server: { name: string; host: string; port: number };
  /** Try to log in. Rejects when that fails. */
  onTest: () => Promise<void>;
  disabled?: boolean;
  /** Why it is disabled */
  hint?: string | null;
}

type Test =
  | { state: "idle" }
  | { state: "testing"; startedAt: number }
  | { state: "works" }
  | { state: "failed"; problem: ConnectionProblem };

/** Keeps the result until it is remounted. Change its `key` when the settings change. */
export function TestConnectionButton({ server, onTest, disabled, hint }: TestConnectionButtonProps) {
  const [test, setTest] = useState<Test>({ state: "idle" });
  /** Rises when a test starts or is given up, so that a late answer is ignored */
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );
  const testing = test.state === "testing";
  const now = useNow(testing);
  const elapsed = testing ? Math.max(0, now - test.startedAt) : 0;

  const handleTest = async () => {
    const current = ++run.current;
    setTest({ state: "testing", startedAt: Date.now() });
    try {
      await onTest();
      if (run.current === current) setTest({ state: "works" });
    } catch (err) {
      if (run.current === current) {
        setTest({ state: "failed", problem: explainConnectionError(err, server) });
      }
    }
  };

  const stop = () => {
    run.current++;
    setTest({ state: "idle" });
  };

  return (
    <div className="space-y-2.5 rounded-2xl bg-well p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" loading={testing} onClick={handleTest} disabled={disabled}>
          <Wifi />
          {testing ? "Testing" : test.state === "idle" ? "Test connection" : "Test again"}
        </Button>
        {testing && (
          <>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">{formatClock(elapsed)}</span>
            <Button type="button" variant="ghost" size="sm" onClick={stop}>
              Stop
            </Button>
          </>
        )}
        {!testing && hint && <p className="min-w-0 flex-1 text-xs text-muted-foreground">{hint}</p>}
        {test.state === "works" && !hint && (
          <motion.p
            role="status"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: "spring", stiffness: 480, damping: 18 }}
            className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-success-ink"
          >
            <CheckCircle2 className="size-4" />
            It works. Badami could sign in.
          </motion.p>
        )}
      </div>
      {testing && (
        <p role="status" className="text-xs text-muted-foreground">
          {elapsed >= 5000
            ? "Slower than usual. The server hasn't finished answering yet."
            : `Reaching ${server.host} and signing in.`}
        </p>
      )}
      {test.state === "failed" && (
        <div role="alert" className="flex gap-2 text-danger-ink">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            <p className="text-[13px] font-semibold">{test.problem.title}</p>
            <p className="text-xs">{test.problem.reason}</p>
            <p className="font-mono text-[11px] break-words opacity-80">{test.problem.raw}</p>
          </div>
        </div>
      )}
    </div>
  );
}
