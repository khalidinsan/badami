import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { useTabActive } from "@/components/layout/TabActive";
import { useDbTransfer } from "@/hooks/useDbTransfer";
import { errorText } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { progressText, type TransferSummary } from "./TransferProgress";

/** Lets a dialog go away while its transfer runs. The host keeps it mounted until `onClose`. */
export interface TransferVisibility {
  hidden?: boolean;
  /** Without it the dialog stays open while the transfer runs */
  onHiddenChange?: (hidden: boolean) => void;
  onClose: () => void;
}

/**
 * `useDbTransfer`, with the same progress and result in the Island. The dialog
 * shows a failure itself, so the Island keeps one only while it is hidden.
 */
export function useTrackedTransfer(
  kind: "import" | "export",
  name: string,
  visibility: TransferVisibility,
) {
  const { running, cancelling, progress, run: start, cancel } = useDbTransfer(name);
  const { tabId, isActive } = useTabActive();
  const visible = isActive && !visibility.hidden;
  const latest = useRef({ ...visibility, visible, cancel });
  latest.current = { ...visibility, visible, cancel };
  /** Runs or failed. A success leaves the Island by itself. */
  const activity = useRef<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    if (!running || !activity.current) return;
    const { updateActivity } = useActivityStore.getState();
    if (cancelling) updateActivity(activity.current, { detail: "Stopping" });
    else if (progress) {
      updateActivity(activity.current, {
        detail: progressText(progress),
        progress: progress.total ? progress.done / progress.total : undefined,
      });
    }
  }, [running, cancelling, progress]);

  // The user came back to a failure
  useEffect(() => {
    if (!visible || running || !activity.current) return;
    useActivityStore.getState().dismissActivity(activity.current);
    activity.current = null;
  }, [visible, running]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activity.current) useActivityStore.getState().dismissActivity(activity.current);
      activity.current = null;
    };
  }, []);

  /** Rejects like the transfer itself */
  const run = async <T extends { cancelled: boolean }>(
    title: string,
    transfer: (operationId: string) => Promise<T>,
    summarize: (result: T) => TransferSummary,
  ) => {
    const { startActivity, finishActivity, failActivity, dismissActivity } =
      useActivityStore.getState();
    const show = () => {
      if (tabId) useAppTabStore.getState().setActiveTab(tabId);
      latest.current.onHiddenChange?.(false);
    };
    const id = `${kind === "import" ? "import" : "transfer"}:${uuidv4()}`;
    activity.current = id;
    startActivity({
      id,
      title,
      detail: "Starting",
      // Large files take a while. That alone is nothing to worry about.
      slowAfterMs: 30_000,
      slowDetail: "Still running",
      onOpen: show,
      onCancel: () => void latest.current.cancel(),
    });

    const fail = (failedTitle: string, detail: string) => {
      if (!mounted.current) return;
      if (latest.current.visible) {
        activity.current = null;
        dismissActivity(id);
        return;
      }
      activity.current = id;
      failActivity(id, {
        title: failedTitle,
        detail,
        onOpen: show,
        action: { label: "Details", run: show },
      });
    };

    let result: T;
    try {
      result = await start(transfer);
    } catch (err) {
      fail(kind === "import" ? "Import failed" : "Export failed", errorText(err));
      throw err;
    }
    const summary = summarize(result);
    if (!mounted.current) return { result, summary };

    if (summary.tone === "success") {
      activity.current = null;
      finishActivity(id, { title: summary.title, detail: summary.detail });
      if (latest.current.hidden) latest.current.onClose();
    } else if (result.cancelled) {
      activity.current = null;
      dismissActivity(id);
      if (latest.current.hidden) {
        toast.info(summary.title, { description: summary.detail });
        latest.current.onClose();
      }
    } else {
      fail(summary.title, summary.detail);
    }
    return { result, summary };
  };

  return { running, cancelling, progress, run, cancel };
}
