import { ArrowLeft, KeyRound, Pencil, RotateCcw, TableProperties, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ConnectionPanel,
  type ConnectionState,
  type ConnectionStep,
  type StepState,
} from "@/components/ui/connection-panel";
import { Tip } from "@/components/ui/tooltip";
import { PageHeader } from "@/components/ui/page-header";
import { placeOf, tunnelServer, useServersById } from "@/components/database/connectionMeta";
import { formatClock, formatTook, useNow } from "@/components/database/elapsed";
import { ENGINE_LABELS, explainFailure, stopConnecting } from "@/lib/dbConnections";
import { CONNECT_STAGES, useDbStore, type ConnectStage } from "@/stores/dbStore";
import type { DbConnectionRow, ServerCredentialRow } from "@/types/db";

const SLOW_AFTER_MS = 5000;

function describeStage(
  stage: ConnectStage,
  conn: DbConnectionRow,
  server: ServerCredentialRow | undefined,
): { label: string; detail: string } {
  const isFile = conn.engine === "sqlite";
  const place = placeOf(conn);
  switch (stage) {
    case "prepare":
      return isFile
        ? { label: "Find the file settings", detail: "Saved in Badami" }
        : {
            label: "Get the sign-in details",
            detail: conn.credential_id ? "From Credentials" : "From the keychain, or typed by you",
          };
    case "connect": {
      if (isFile) return { label: "Open the file", detail: conn.sqlite_file_path ?? "" };
      const user = conn.username ? `${place}, as ${conn.username}` : place;
      // The backend reports these as one step
      return conn.use_ssh_tunnel === 1
        ? {
            label: `Open a tunnel${server ? ` through ${server.name}` : ""} and sign in`,
            detail: user,
          }
        : { label: "Reach the database and sign in", detail: user };
    }
    case "read":
      return { label: "Read the tables", detail: "So they are there when it opens" };
  }
}

interface ConnectPanelProps {
  connection: DbConnectionRow;
  /** Leave this screen. A connection on its way continues. */
  onBack: () => void;
  onRetry: () => void;
  onAskPassword: () => void;
  onEdit: () => void;
  /** Open the workspace while the tables are still being read */
  onOpenNow: () => void;
}

/** Opening a connection, from start to end, with the stages the app really goes through. */
export function ConnectPanel({
  connection: conn,
  onBack,
  onRetry,
  onAskPassword,
  onEdit,
  onOpenNow,
}: ConnectPanelProps) {
  const attempt = useDbStore((s) => s.attempts[conn.id]);
  const server = tunnelServer(conn, useServersById());
  const error = attempt?.error ?? null;
  const now = useNow(!!attempt && error === null);

  const failure = error === null ? null : explainFailure(conn, error);
  const elapsed = attempt ? now - attempt.startedAt : 0;
  const isSlow = !failure && elapsed >= SLOW_AFTER_MS;
  const isReading = attempt?.stage === "read";
  const state: ConnectionState = failure ? "failed" : isSlow ? "slow" : "connecting";
  const current = attempt ? CONNECT_STAGES.indexOf(attempt.stage) : 0;

  const steps = CONNECT_STAGES.map((stage, i): ConnectionStep => {
    const { label, detail } = describeStage(stage, conn, server);
    const took = attempt?.took[stage];
    let step: StepState = "waiting";
    if (i < current) step = "done";
    else if (i === current) step = failure ? "failed" : isSlow ? "slow" : "active";
    return {
      label,
      detail: step === "failed" ? failure?.title : step === "slow" ? `${detail}. Still waiting for an answer.` : detail,
      state: step,
      time:
        step === "done" && took !== undefined
          ? formatTook(took)
          : attempt && (step === "active" || step === "slow")
            ? formatClock(now - attempt.stageStartedAt)
            : undefined,
    };
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center pl-4">
        <Tip label="Back to connections" side="bottom">
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label="Back to connections">
            <ArrowLeft />
          </Button>
        </Tip>
        <PageHeader
          title={conn.name}
          subtitle={`${ENGINE_LABELS[conn.engine] ?? conn.engine}, ${placeOf(conn)}`}
          className="flex-1 pl-2"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-24 [@media(max-height:640px)]:pt-1 [@media(max-height:640px)]:pb-6">
        <ConnectionPanel
          state={state}
          art={failure?.isPassword ? "vault" : "database"}
          title={failure?.title ?? `Connecting to ${conn.name}`}
          description={
            failure ? (
              <>
                {failure.description}
                <code className="mt-2 block max-h-28 overflow-y-auto rounded-xl bg-danger-soft px-3 py-2 text-left font-mono text-xs break-words whitespace-pre-wrap text-danger-ink select-text">
                  {error}
                </code>
              </>
            ) : isSlow ? (
              "This takes longer than usual. You can wait, stop, or go back while it continues."
            ) : (
              "Usually takes a few seconds."
            )
          }
          steps={steps}
          actions={
            failure ? (
              <>
                {failure.isPassword && !conn.credential_id ? (
                  <Button onClick={onAskPassword}>
                    <KeyRound />
                    Enter password
                  </Button>
                ) : (
                  <Button onClick={onRetry}>
                    <RotateCcw />
                    Try again
                  </Button>
                )}
                <Button variant="outline" onClick={onEdit}>
                  <Pencil />
                  Edit connection
                </Button>
                {failure.isPassword && !conn.credential_id && (
                  <Button variant="ghost" onClick={onRetry}>
                    <RotateCcw />
                    Try again
                  </Button>
                )}
              </>
            ) : (
              <>
                {isReading && (
                  <Button variant="secondary" onClick={onOpenNow}>
                    <TableProperties />
                    Open now
                  </Button>
                )}
                <Button variant="outline" onClick={() => stopConnecting(conn.id)}>
                  <X />
                  Stop
                </Button>
              </>
            )
          }
        />
      </div>
    </div>
  );
}
