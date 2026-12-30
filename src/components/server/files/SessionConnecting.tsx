import { useEffect, useState } from "react";
import { List, RefreshCw, WifiOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectionPanel, type StepState } from "@/components/ui/connection-panel";
import { Spinner } from "@/components/ui/spinner";
import { explainConnectionError } from "@/lib/serverConnect";
import { cn } from "@/lib/utils";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import type { ServerCredentialRow } from "@/types/db";

const SLOW_AFTER_SECONDS = 5;

/** Seconds since `running` became true */
function useElapsed(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    setSeconds(0);
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return seconds;
}

interface SessionConnectingProps {
  server: ServerCredentialRow;
  sessionTabId: string;
  /** False when it has failed */
  connecting: boolean;
  error: unknown;
  /** What comes after signing in */
  next: { label: string; detail: string };
  onRetry: () => void;
}

/** The first connection of a files or code session, from trying to failing. */
export function SessionConnecting({
  server,
  sessionTabId,
  connecting,
  error,
  next,
  onRetry,
}: SessionConnectingProps) {
  const seconds = useElapsed(connecting);
  const { closeTab, setVisible } = useServerSessionStore.getState();
  const problem = connecting ? null : explainConnectionError(error ?? "Not connected.", server);
  const slow = connecting && seconds >= SLOW_AFTER_SECONDS;
  const state = problem ? "failed" : slow ? "slow" : "connecting";
  const stepState: StepState = state === "connecting" ? "active" : state;

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4">
      <ConnectionPanel
        className="my-auto max-w-[460px] shadow-none"
        state={state}
        title={problem?.title ?? (slow ? "Slower than usual" : `Connecting to ${server.name}`)}
        description={
          problem?.reason ??
          (slow
            ? "The server hasn't answered yet. You can keep waiting or stop."
            : `As ${server.username}, on ${server.host}`)
        }
        steps={[
          {
            label: "Reach the server and sign in",
            detail: problem?.raw ?? (slow ? `No answer from port ${server.port} yet` : `On port ${server.port}`),
            state: stepState,
            time: connecting
              ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
              : undefined,
          },
          { ...next, state: "waiting" },
        ]}
        actions={
          problem ? (
            <>
              <Button onClick={onRetry}>
                <RefreshCw />
                Try again
              </Button>
              <Button variant="outline" onClick={() => setVisible(false)}>
                <List />
                Go to servers
              </Button>
              <Button variant="ghost" onClick={() => void closeTab(sessionTabId)}>
                Close session
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => void closeTab(sessionTabId)}>
              <X />
              Stop
            </Button>
          )
        }
      />
    </div>
  );
}

/** The connection was lost, but what was loaded is still on screen. */
export function ConnectionLost({
  server,
  reconnecting,
  error,
  onReconnect,
}: {
  server: ServerCredentialRow;
  reconnecting: boolean;
  error: unknown;
  onReconnect: () => void;
}) {
  return (
    <div
      role="status"
      className={cn(
        "mx-3 mb-2 flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] transition-colors",
        reconnecting ? "bg-blue-soft text-blue-ink" : "bg-warning-soft text-warning-ink",
      )}
    >
      {reconnecting ? <Spinner /> : <WifiOff className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1 break-words">
        {reconnecting
          ? `Reconnecting to ${server.name}`
          : `Not connected. ${explainConnectionError(error ?? "The connection ended.", server).raw}`}
      </span>
      {!reconnecting && (
        <Button size="sm" variant="outline" onClick={onReconnect}>
          <RefreshCw />
          Reconnect
        </Button>
      )}
    </div>
  );
}
