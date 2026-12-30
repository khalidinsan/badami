import { RotateCw } from "lucide-react";
import { StatusPill } from "@/components/ui/status-pill";
import type { SshSessionState } from "@/hooks/useSshSession";
import { describeConnection } from "./sessionStatus";
import { useNow } from "./useNow";

/** Always in sight above the terminal, with the way back when the connection is gone. */
export function ConnectionStatus({
  state,
  onReconnectNow,
  onReconnect,
}: {
  state: SshSessionState;
  onReconnectNow: () => void;
  onReconnect: () => void;
}) {
  const { status, retry, ending } = state;
  const ended = status === "disconnected" || status === "idle";
  const now = useNow(!ended);
  const { tone, label, detail } = describeConnection(state, now);
  const waiting = retry !== null && retry.at !== null;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <span className="dark contents">
        <StatusPill tone={tone}>{label}</StatusPill>
      </span>
      {detail && (
        <span
          title={detail}
          className="min-w-0 truncate font-mono text-[11px] text-[#8fa3d1] tabular-nums"
        >
          {detail}
        </span>
      )}
      {(waiting || ended) && (
        <button
          type="button"
          onClick={waiting ? onReconnectNow : onReconnect}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3 text-xs font-semibold text-white outline-none transition-[background-color,transform] duration-150 hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]"
        >
          <RotateCw className="size-3.5" />
          {waiting ? "Reconnect now" : ending?.kind === "closed" ? "Open again" : "Reconnect"}
        </button>
      )}
    </div>
  );
}
