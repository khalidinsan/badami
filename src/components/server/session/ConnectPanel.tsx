import { Pencil, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ConnectionPanel,
  type ConnectionState,
  type ConnectionStep,
  type StepState,
} from "@/components/ui/connection-panel";
import type { SshSessionState, SshStep } from "@/hooks/useSshSession";
import { explainConnectionError } from "@/lib/serverConnect";
import type { ServerCredentialRow } from "@/types/db";
import { formatClock, useNow } from "./useNow";

const SLOW_AFTER_MS = 5000;

const loginSource = (authType: string) =>
  authType === "password"
    ? "Your saved password"
    : authType === "credential"
      ? "The password from Credentials"
      : "Your private key";

/** The first connection of a terminal, until its shell is ready. */
export function ConnectPanel({
  server,
  session,
  onRetry,
  onStop,
  onEdit,
  onClose,
}: {
  server: ServerCredentialRow;
  session: SshSessionState;
  onRetry: () => void;
  onStop: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { status, step, stepStartedAt, took, ending } = session;
  // "idle" without an ending: the first render, before it starts
  const running = !ending && status !== "connected";
  const now = useNow(running);
  const elapsed = stepStartedAt ? Math.max(0, now - stepStartedAt) : 0;
  const slow = running && elapsed >= SLOW_AFTER_MS;
  const problem = ending?.kind === "failed" ? explainConnectionError(ending.error, server) : null;

  const stepFor = (
    id: SshStep,
    label: string,
    detail: string,
    slowDetail: string,
    doneDetail = detail,
  ): ConnectionStep => {
    const ms = took[id];
    if (ms !== undefined) return { label, detail: doneDetail, state: "done", time: `${(ms / 1000).toFixed(1)} s` };
    if (id !== step) return { label, detail, state: "waiting" };
    if (problem) return { label, detail: problem.raw, state: "failed" };
    if (!running) return { label, detail, state: "waiting" };
    const state: StepState = slow ? "slow" : "active";
    return { label, detail: slow ? slowDetail : detail, state, time: formatClock(elapsed) };
  };
  const steps = [
    stepFor(
      "login",
      "Get your saved login",
      loginSource(server.auth_type),
      "Your system may be asking for permission to read it",
    ),
    stepFor(
      "server",
      "Reach the server and sign in",
      `${server.host}, port ${server.port}. Checks the server's key, then opens a shell as ${server.username}.`,
      `Nothing from port ${server.port} yet`,
      `Signed in as ${server.username}`,
    ),
  ];

  let state: ConnectionState = "connecting";
  let title = `Connecting to ${server.name}`;
  let description = "Usually takes a few seconds";
  if (status === "connected") {
    state = "connected";
    title = "Connected";
    description = "Opening your terminal";
  } else if (problem) {
    state = "failed";
    title = problem.title;
    description = problem.reason;
  } else if (ending) {
    state = "failed";
    title = ending.kind === "stopped" ? "Stopped connecting" : "The session ended";
    description =
      ending.kind === "stopped"
        ? `Badami isn't connected to ${server.name}.`
        : `${server.name} closed the shell right away.`;
  } else if (slow) {
    state = "slow";
    title = "Slower than usual";
    description =
      step === "login"
        ? "Badami is still waiting for your saved login."
        : "The server hasn't finished answering. If Badami asks about the server's key, answer that first. It gives up by itself if nothing comes.";
  }

  return (
    <ConnectionPanel
      state={state}
      title={title}
      description={description}
      steps={steps}
      actions={
        status === "connected" ? null : ending ? (
          <>
            <Button onClick={onRetry}>
              <RotateCw />
              Try again
            </Button>
            <Button variant="secondary" onClick={onEdit}>
              <Pencil />
              Edit server
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Close session
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onStop}>
            <X />
            Stop
          </Button>
        )
      }
    />
  );
}
