import { useEffect, useRef, useState } from "react";
import { useFlash } from "@/components/ui/motion";
import { errorText, toastError } from "@/lib/errors";
import type { SettingFailure } from "./SettingsSection";

/**
 * Runs the change of one setting, and answers in its row: "Saved", or why not with "Try again".
 * Spread `row` on the `SettingsRow`. A toast tells about a failure after the page was left.
 */
export function useSettingAction() {
  const [saved, markSaved] = useFlash();
  const [failure, setFailure] = useState<SettingFailure | null>(null);
  const [running, setRunning] = useState(false);
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  const run = async (failed: string, action: () => Promise<unknown>) => {
    const retry = () => void run(failed, action);
    setFailure(null);
    setRunning(true);
    try {
      await action();
      markSaved();
    } catch (err) {
      if (err === "CANCELLED") return;
      if (isShown.current) {
        console.error(failed, err);
        setFailure({ text: `${failed}. ${errorText(err)}`, retry });
      } else toastError(failed, err, retry);
    } finally {
      setRunning(false);
    }
  };
  return { row: { saved, failure }, running, run };
}
