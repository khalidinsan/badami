import { useEffect, useState, type ReactNode } from "react";
import { Download, RefreshCw } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { formatBytes } from "@/types/api";
import type { SyncInfo } from "@/db/client";
import type { Activity } from "@/stores/activityStore";
import { describeSyncError, syncNow, useSyncStore } from "@/stores/syncStore";

dayjs.extend(relativeTime);

interface Look {
  tone: StatusTone;
  /** The state in one or two words */
  pill: string;
  title: ReactNode;
  description: ReactNode;
}

function describeState(sync: SyncInfo, running: Activity | undefined): Look {
  if (running) {
    return {
      tone: running.state === "slow" ? "slow" : "working",
      pill: running.state === "slow" ? "Slow" : "Working",
      title: running.title,
      description: running.detail ?? "",
    };
  }
  if (!sync.enabled) {
    return {
      tone: "idle",
      pill: "Off",
      title: "Sync is off",
      description: "Keep the same data on all your devices, through your own Turso database.",
    };
  }
  if (sync.status === "syncing") {
    return {
      tone: "working",
      pill: "Syncing",
      title: sync.read_only ? "Downloading your synced data" : "Syncing",
      description: "Getting the latest from your other devices.",
    };
  }
  const problem = sync.error ? describeSyncError(sync.error) : null;
  if (sync.read_only) {
    return {
      tone: "failed",
      pill: "Read only",
      title: "Your synced data isn't here yet",
      description: `You see the local copy from before sync was turned on, and changes are off until the download works.${
        problem ? ` ${problem.title}. ${problem.hint}` : ""
      }`,
    };
  }
  if (sync.status === "offline") {
    return {
      tone: "slow",
      pill: "Offline",
      title: "Can't reach the sync server",
      description: `You can still read everything, but saving changes needs a connection. ${
        sync.interval_minutes > 0
          ? "Badami keeps trying in the background."
          : "Sync again when you're back online."
      }`,
    };
  }
  if (sync.status === "error") {
    return {
      tone: "failed",
      pill: "Needs attention",
      title: problem?.title ?? "Sync didn't work",
      description: problem?.hint ?? "Try again.",
    };
  }
  if (sync.status === "synced" && sync.last_synced_at) {
    return {
      tone: "ok",
      pill: "Synced",
      // Not read out again each minute; the pill tells when the state changes
      title: "Synced",
      description: (
        <span aria-live="off">
          {[
            dayjs(sync.last_synced_at).fromNow(),
            sync.sync_db_size > 0 && `${formatBytes(sync.sync_db_size)} on this computer`,
            sync.duration_ms != null && `took ${sync.duration_ms} ms`,
          ]
            .filter(Boolean)
            .join(", ")}
        </span>
      ),
    };
  }
  return {
    tone: "idle",
    pill: "On",
    title: "Not synced yet",
    description: "Sync is on, but nothing was synced since Badami started.",
  };
}

/** The state of sync in words, and the next step. */
export function SyncHero({ running }: { running: Activity | undefined }) {
  const sync = useSyncStore();
  const look = describeState(sync, running);
  const busy = !!running || sync.status === "syncing";

  // Keeps "2 minutes ago" true
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const failed = !busy && (sync.read_only || sync.status === "error" || sync.status === "offline");
  // A failed sync keeps the time of the last one that worked
  const lastWorked = failed && sync.last_synced_at;

  return (
    <section className="surface-card flex flex-wrap items-center gap-4 p-5">
      <AppTile name="sync" className="size-12" />
      <div className="min-w-52 flex-1" aria-live="polite">
        <div key={look.pill} className="animate-[view-state-in_160ms_ease-out]">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-[17px] leading-6 font-semibold">{look.title}</h2>
            {look.tone !== "ok" && <StatusPill tone={look.tone}>{look.pill}</StatusPill>}
          </div>
          <p className="text-[13px] leading-[18px] break-words text-ink-2">
            {look.description}
            {lastWorked && ` Last synced ${dayjs(lastWorked).fromNow()}.`}
          </p>
        </div>
      </div>
      {sync.enabled && (
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void syncNow()}>
          {sync.read_only ? <Download /> : <RefreshCw />}
          {busy ? "Working" : failed ? "Try again" : "Sync now"}
        </Button>
      )}
    </section>
  );
}
