import { Key } from "lucide-react";
import { ErrorState } from "@/components/ui/view-state";
import { CopyButton } from "./CopyButton";
import { useTotp } from "@/hooks/useTotp";
import { copyText } from "@/lib/credentialSecret";
import type { CredentialTotpRow } from "@/types/db";

interface TotpDisplayProps {
  totp: CredentialTotpRow;
}

export function TotpDisplay({ totp }: TotpDisplayProps) {
  const period = totp.period_seconds ?? 30;
  const { code, remainingSeconds, error, retry } = useTotp({
    encryptedSecret: totp.encrypted_secret,
    iv: totp.iv,
    digits: totp.digits ?? 6,
    period,
    algorithm: totp.algorithm ?? "SHA1",
  });

  if (error !== null) {
    return <ErrorState title="Couldn't make the TOTP code" error={error} onRetry={retry} compact />;
  }

  const progress = remainingSeconds / period;

  // Format code with space in middle: "482917" → "482 917"
  const displayCode = code ?? "------";
  const formatted = displayCode.length === 6
    ? `${displayCode.slice(0, 3)} ${displayCode.slice(3)}`
    : displayCode;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Key className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
          TOTP
        </span>
      </div>
      <div className="flex items-center gap-3">
        <div className="rounded-lg border border-border/60 bg-muted/30 px-4 py-2">
          <span className="text-2xl font-bold font-mono tracking-widest tabular-nums">
            {formatted}
          </span>
        </div>
        {code && <CopyButton onCopy={() => copyText(code)} label="TOTP code" />}
        <div className="flex items-center gap-2">
          {/* Progress bar */}
          <div className="h-1.5 w-16 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full bg-primary transition-all duration-1000 ease-linear"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {remainingSeconds}s
          </span>
        </div>
      </div>
    </div>
  );
}
