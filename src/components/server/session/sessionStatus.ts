import type { StatusTone } from "@/components/ui/status-pill";
import type { SshConnectionStatus, SshSessionState } from "@/hooks/useSshSession";
import type { SessionTab } from "@/stores/serverSessionStore";
import { formatClock } from "./useNow";

type Status = Pick<SessionTab, "status" | "failedAt">;

export function sessionTone({ status, failedAt }: Status): StatusTone {
  if (status === "connected") return "ok";
  if (status === "connecting") return "working";
  if (status === "reconnecting") return "slow";
  return failedAt ? "failed" : "idle";
}

export function sessionLabel({ status, failedAt }: Status): string {
  if (status === "connected") return "Connected";
  if (status === "connecting") return "Connecting";
  if (status === "reconnecting") return "Reconnecting";
  return failedAt ? "Couldn't connect" : "Not connected";
}

const RANK: StatusTone[] = ["ok", "working", "slow", "failed", "idle"];

/** The session that says most about a server: a connected one first. */
export function mainSession(tabs: SessionTab[], serverId: string): SessionTab | undefined {
  return tabs
    .filter((t) => t.server.id === serverId)
    .sort((a, b) => RANK.indexOf(sessionTone(a)) - RANK.indexOf(sessionTone(b)))[0];
}

/** What the terminal says about its connection, at this moment */
export function describeConnection(
  state: SshSessionState,
  now: number,
): { tone: StatusTone; label: string; detail?: string } {
  const { status, connectedAt, silentSince, retry, stepStartedAt, ending } = state;
  const since = (start: number) => formatClock(now - start);
  switch (status) {
    case "connected":
      return silentSince === null
        ? { tone: "ok", label: "Connected", detail: connectedAt === null ? undefined : since(connectedAt) }
        : { tone: "slow", label: "Not responding", detail: `No answer for ${since(silentSince)}` };
    case "connecting":
      return { tone: "working", label: "Connecting", detail: since(stepStartedAt) };
    case "reconnecting": {
      if (!retry) return { tone: "slow", label: "Reconnecting" };
      return retry.at === null
        ? {
            tone: "slow",
            label: "Reconnecting",
            detail: `Attempt ${retry.attempt} of ${retry.max}, ${since(stepStartedAt)}`,
          }
        : { tone: "slow", label: "Dropped", detail: `Trying again in ${secondsUntil(retry.at, now)} s` };
    }
    default:
      switch (ending?.kind) {
        case "dropped":
          return { tone: "failed", label: "Not connected" };
        case "failed":
          return { tone: "failed", label: "Couldn't connect" };
        case "closed":
          return { tone: "idle", label: "Ended", detail: "The shell closed" };
        default:
          return { tone: "idle", label: "Not connected" };
      }
  }
}

export const secondsUntil = (at: number, now: number) => Math.max(1, Math.ceil((at - now) / 1000));

const STATUS_RANK: SshConnectionStatus[] = ["connected", "connecting", "reconnecting", "disconnected", "idle"];

/** One status for a tab with several shells: the best one, so a tab that works says so. */
export const mainStatus = (states: SshSessionState[]): SshConnectionStatus =>
  STATUS_RANK.find((status) => states.some((s) => s.status === status)) ?? "idle";
