import { useEffect, useState, type ReactNode } from "react";
import { Eye, EyeOff, TriangleAlert, ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProgressRing } from "@/components/ui/progress";
import { Tip } from "@/components/ui/tooltip";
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
  /** The item, for the title of the big characters */
  of?: string;
}

/** One value of an item: what it is, the value, and what to do with it. */
export function SecretRow({
  label,
  value,
  secret,
  mono,
  actions,
  note,
  onCopied,
  of,
}: SecretRowProps) {
  const [visible, setVisible] = useState(false);
  const [large, setLarge] = useState(false);
  const [left, setLeft] = useState(HIDE_AFTER_MS);

  useEffect(() => {
    if (!visible) return;
    const end = Date.now() + HIDE_AFTER_MS;
    setLeft(HIDE_AFTER_MS);
    const timer = setInterval(() => {
      const rest = end - Date.now();
      setLeft(Math.max(0, rest));
      if (rest <= 0) setVisible(false);
    }, 1000);
    return () => clearInterval(timer);
  }, [visible]);

  return (
    <div className="flex min-h-14 items-center gap-2 rounded-2xl bg-well py-2 pr-2 pl-3.5">
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "truncate text-xs text-muted-foreground",
            mono && "font-mono",
          )}
        >
          {label}
        </p>
        {value === null ? (
          <p className="flex items-center gap-1.5 text-sm text-warning-ink">
            <TriangleAlert className="size-3.5 shrink-0" />
            Can't decrypt this value
          </p>
        ) : !value ? (
          <p className="text-sm text-muted-foreground">Empty</p>
        ) : secret && !visible ? (
          // Always as many dots, so they don't tell the length
          <p
            key="hidden"
            aria-label="Hidden"
            className="animate-[view-state-in_160ms_ease-out] text-sm font-bold tracking-widest"
          >
            ••••••••••••
          </p>
        ) : (
          <p
            key="shown"
            className={cn(
              "animate-[view-state-in_160ms_ease-out] text-sm break-all select-text",
              secret &&
                "max-h-48 overflow-y-auto font-mono text-[13px] whitespace-pre-wrap",
            )}
          >
            {value}
          </p>
        )}
        {value && note}
      </div>
      {value && (
        <div className="flex shrink-0 items-center gap-0.5">
          {secret && visible && (
            <ProgressRing
              value={left / HIDE_AFTER_MS}
              label="Time until it hides again"
              strokeWidth={14}
              className="motion-mark mr-1 size-5"
            />
          )}
          {secret && (
            <Tip label={visible ? "Hide" : "Show for 30 seconds"}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${visible ? "Hide" : "Show"} ${label}`}
                onClick={() => setVisible((v) => !v)}
              >
                {visible ? <EyeOff /> : <Eye />}
              </Button>
            </Tip>
          )}
          {secret && value.length <= 128 && !value.includes("\n") && (
            <Tip label="Show in big characters">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Show ${label} in big characters`}
                onClick={() => setLarge(true)}
              >
                <ZoomIn />
              </Button>
            </Tip>
          )}
          {actions}
          <CopyButton value={value} label={label} onCopied={onCopied} />
        </div>
      )}
      {large && value && (
        <LargeText
          label={label}
          of={of}
          value={value}
          onClose={() => setLarge(false)}
        />
      )}
    </div>
  );
}
