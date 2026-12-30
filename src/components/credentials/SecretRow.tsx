import { useEffect, useState, type ReactNode } from "react";
import { Eye, EyeOff, TriangleAlert, ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyButton } from "./CopyButton";
import { LargeText } from "./LargeText";

/** Someone who walked away shouldn't leave a password on the screen. */
const HIDE_AFTER_MS = 30_000;

interface SecretRowProps {
  label: string;
  /** Null when it can't be decrypted */
  value: string | null;
  /** Hide the value until it is revealed */
  secret?: boolean;
  mono?: boolean;
  /** Before the copy button */
  actions?: ReactNode;
  /** Under the value, such as its strength */
  note?: ReactNode;
  onCopied?: () => void;
}

/** One value of an item: what it is, the value, and what to do with it. */
export function SecretRow({ label, value, secret, mono, actions, note, onCopied }: SecretRowProps) {
  const [visible, setVisible] = useState(false);
  const [large, setLarge] = useState(false);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setVisible(false), HIDE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [visible]);

  return (
    <div className="flex min-h-14 items-center gap-2 rounded-2xl bg-well py-2 pr-2 pl-3.5">
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-xs text-muted-foreground", mono && "font-mono")}>{label}</p>
        {value === null ? (
          <p className="flex items-center gap-1.5 text-sm text-warning-ink">
            <TriangleAlert className="size-3.5 shrink-0" />
            Can't decrypt this value
          </p>
        ) : !value ? (
          <p className="text-sm text-muted-foreground">Empty</p>
        ) : secret && !visible ? (
          // Always as many dots, so they don't tell the length
          <p aria-label="Hidden" className="text-sm font-bold tracking-widest">
            ••••••••••••
          </p>
        ) : (
          <p
            className={cn(
              "text-sm break-all select-text",
              secret && "max-h-48 overflow-y-auto font-mono text-[13px] whitespace-pre-wrap",
            )}
          >
            {value}
          </p>
        )}
        {value && note}
      </div>
      {value && (
        <div className="flex shrink-0 items-center gap-0.5">
          {secret && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`${visible ? "Hide" : "Show"} ${label}`}
              title={visible ? "Hide" : "Show for 30 seconds"}
              onClick={() => setVisible((v) => !v)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </Button>
          )}
          {secret && value.length <= 128 && !value.includes("\n") && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Show ${label} in big characters`}
              title="Show in big characters"
              onClick={() => setLarge(true)}
            >
              <ZoomIn />
            </Button>
          )}
          {actions}
          <CopyButton value={value} label={label} onCopied={onCopied} />
        </div>
      )}
      {large && value && <LargeText label={label} value={value} onClose={() => setLarge(false)} />}
    </div>
  );
}
