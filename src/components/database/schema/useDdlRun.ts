import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { useTabActive } from "@/components/layout/TabActive";
import { executeDdl, type DdlResult } from "@/lib/dbApi";
import { errorText } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import { useAppTabStore } from "@/stores/appTabStore";

/**
 * Runs schema statements and says so in the Island. The caller shows the
 * error, so the Island keeps a failure only while the page is hidden.
 */
export function useDdlRun(poolId: string, database: string | null) {
  const { tabId, isActive } = useTabActive();
  const [running, setRunning] = useState(false);
  const failed = useRef<string | null>(null);
  const visible = useRef(isActive);
  visible.current = isActive;

  const dismissFailure = useCallback(() => {
    if (failed.current) useActivityStore.getState().dismissActivity(failed.current);
    failed.current = null;
  }, []);
  useEffect(() => {
    if (isActive) dismissFailure();
  }, [isActive, dismissFailure]);
  useEffect(() => dismissFailure, [dismissFailure]);

  /** Never rejects: a failure to run at all is an error after 0 statements. */
  const run = async (
    statements: string[],
    words: { running: string; done: string; failed: string },
  ): Promise<DdlResult> => {
    dismissFailure();
    const id = `db:${poolId}:ddl:${uuidv4()}`;
    const { startActivity, finishActivity, failActivity, dismissActivity } =
      useActivityStore.getState();
    const onOpen = tabId ? () => useAppTabStore.getState().setActiveTab(tabId) : undefined;
    const count = `${statements.length} statement${statements.length === 1 ? "" : "s"}`;
    startActivity({ id, title: words.running, detail: count, onOpen });
    setRunning(true);
    let result: DdlResult;
    try {
      result = await executeDdl({ poolId, database, statements });
    } catch (err) {
      result = { executed: 0, error: errorText(err) };
    }
    setRunning(false);
    if (result.error === null) {
      finishActivity(id, { title: words.done, detail: `${count} ran` });
    } else if (visible.current) {
      dismissActivity(id);
    } else {
      failed.current = id;
      failActivity(id, {
        title: words.failed,
        detail: result.error,
        onOpen,
        action: onOpen && { label: "Show", run: onOpen },
      });
    }
    return result;
  };

  return { running, run };
}
