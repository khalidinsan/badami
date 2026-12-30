import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Steps } from "@/components/settings/Steps";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { quickAccess } from "./api";

const STEPS = [
  "Open the Accessibility settings with the button",
  "Turn on Badami in the list. macOS may ask for your password",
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
  const [opened, setOpened] = useState(false);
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
      setOpened(true);
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="space-y-4 text-[13px]">
      <Steps current={opened ? 1 : 0} steps={[...STEPS, lastStep].map((title) => ({ title }))} />
      <p className="text-xs text-muted-foreground">
        It is on, but doesn&apos;t work? Remove Badami from the list with the minus button, then add it
        again. This can happen after an update.
      </p>
      {error && (
        <p role="alert" className="text-xs font-medium text-danger-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void open()}>
          <ExternalLink />
          Open Accessibility settings
        </Button>
        {children}
      </div>
    </div>
  );
}
