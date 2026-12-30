import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { quickAccess } from "./api";

const STEPS = [
  "Open the Accessibility settings with the button below.",
  "Turn on Badami in the list. macOS may ask for your password.",
];

/** How to allow typing on macOS. Calls `onAllowed` once it is allowed. */
export function PermissionSteps({
  lastStep,
  onAllowed,
  children,
}: {
  /** The small window closes when System Settings opens */
  lastStep: string;
  onAllowed: () => void;
  /** More buttons */
  children?: ReactNode;
}) {
  const [error, setError] = useState("");
  const allowed = useRef(onAllowed);
  allowed.current = onAllowed;

  // macOS sends no message when the permission is given
  useEffect(() => {
    const timer = setInterval(async () => {
      if ((await quickAccess.typing().catch(() => null)) !== "ready") return;
      clearInterval(timer);
      allowed.current();
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const open = async () => {
    setError("");
    try {
      await quickAccess.requestPermission();
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="space-y-3 text-[13px]">
      <ol className="space-y-2">
        {[...STEPS, lastStep].map((step, i) => (
          <li key={step} className="flex items-start gap-2.5">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-blue-soft text-[11px] font-semibold text-blue-ink">
              {i + 1}
            </span>
            <span className="text-ink-2">{step}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        Badami is on, but it still doesn&apos;t work? Remove it from the list with the minus button,
        then add it again. This can happen after an update.
      </p>
      {error && (
        <p role="alert" className="text-xs font-medium text-danger-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button size="sm" onClick={() => void open()}>
          <ExternalLink />
          Open Accessibility settings
        </Button>
        {children}
      </div>
    </div>
  );
}
