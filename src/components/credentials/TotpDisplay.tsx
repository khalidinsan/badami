import { ErrorState } from "@/components/ui/view-state";
import { ProgressRing } from "@/components/ui/progress";
import { useTotp } from "@/hooks/useTotp";
import { cn } from "@/lib/utils";
import type { CredentialTotpRow } from "@/types/db";
import { CopyButton } from "./CopyButton";

interface TotpDisplayProps {
  totp: CredentialTotpRow;
}

export function TotpDisplay({ totp }: TotpDisplayProps) {
  const period = totp.period_seconds ?? 30;
  const { code, remainingSeconds, error, retry } = useTotp(totp);

  if (error !== null) {
    return (
      <ErrorState
        title="Couldn't make the one-time code"
        error={error}
        onRetry={retry}
        compact
        className="rounded-2xl bg-well"
      />
    );
  }

  // "482917" reads easier as "482 917"
  const shown = code?.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
  const ending = remainingSeconds <= 5;

  return (
    <div className="flex min-h-14 items-center gap-2 rounded-2xl bg-well py-2 pr-2 pl-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">One-time code</p>
        {shown ? (
          <p key={shown} className="animate-[view-state-in_160ms_ease-out] font-mono text-base font-semibold tracking-wider tabular-nums select-text">
            {shown}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Making a code</p>
        )}
      </div>
      {code && (
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              "text-xs tabular-nums",
              ending ? "font-semibold text-warning-ink" : "text-muted-foreground",
            )}
          >
            {remainingSeconds} s
          </span>
          <ProgressRing
            value={remainingSeconds / period}
            label="Time left for this code"
            strokeWidth={14}
            className={cn("size-5", ending && "text-warning")}
          />
          <CopyButton value={code} label="one-time code" />
        </div>
      )}
    </div>
  );
}
