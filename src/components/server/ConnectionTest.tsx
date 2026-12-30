import { useEffect, useRef, useState } from "react";
import { PlugZap, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Spinner } from "@/components/ui/spinner";
import { explainConnectionError, type ConnectionProblem } from "@/lib/serverConnect";
import { formatClock, useNow } from "./session/useNow";

const SLOW_AFTER_MS = 5000;

type Test =
  | { state: "idle" }
  | { state: "testing"; startedAt: number }
  | { state: "works" }
  | { state: "failed"; problem: ConnectionProblem };

/** A try to sign in. Stopping it only drops the answer: the login itself can't be cancelled. */
export function useConnectionTest() {
  const [test, setTest] = useState<Test>({ state: "idle" });
  /** Rises when a test starts or is given up, so that a late answer is ignored */
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
    },
    [],
  );
  return {
    test,
    clear: () => {
      run.current++;
      setTest((t) => (t.state === "idle" ? t : { state: "idle" }));
    },
    start: async (server: { name: string; host: string; port: number }, signIn: () => Promise<void>) => {
      const current = ++run.current;
      setTest({ state: "testing", startedAt: Date.now() });
      try {
        await signIn();
        if (run.current === current) setTest({ state: "works" });
      } catch (err) {
        if (run.current === current) setTest({ state: "failed", problem: explainConnectionError(err, server) });
      }
    },
  };
}

export function ConnectionTestButton({
  test,
  disabled,
  onTest,
  onStop,
}: {
  test: Test;
  disabled?: boolean;
  onTest: () => void;
  onStop: () => void;
}) {
  if (test.state === "testing") {
    return (
      <Button type="button" variant="ghost" className="text-blue-ink" onClick={onStop}>
        <X />
        Stop
      </Button>
    );
  }
  const again = test.state !== "idle";
  return (
    <Button type="button" variant="ghost" className={again ? "text-blue-ink" : undefined} disabled={disabled} onClick={onTest}>
      {again ? <RotateCw /> : <PlugZap />}
      {again ? "Test again" : "Test connection"}
    </Button>
  );
}

/** The answer. Not for "idle". */
export function ConnectionTestNotice({ test, host, username }: { test: Test; host: string; username: string }) {
  const testing = test.state === "testing";
  const now = useNow(testing);
  if (testing) {
    const elapsed = Math.max(0, now - test.startedAt);
    const slow = elapsed >= SLOW_AFTER_MS;
    return (
      <Notice
        tone={slow ? "warning" : "blue"}
        icon={<Spinner />}
        title={
          <>
            {slow ? "Slower than usual" : "Testing"}
            {/* Out of the live region, or it is read every second */}
            <span aria-hidden className="tabular-nums">, {formatClock(elapsed)}</span>
          </>
        }
      >
        {slow ? "The server hasn't finished answering yet." : `Reaching ${host} and signing in.`}
      </Notice>
    );
  }
  if (test.state === "works") {
    return (
      <Notice tone="success" title="It works. Badami could sign in.">
        Signed in as {username} on {host}.
      </Notice>
    );
  }
  if (test.state === "failed") {
    return (
      <Notice title={test.problem.title} raw={test.problem.raw}>
        {test.problem.reason}
      </Notice>
    );
  }
  return null;
}
