import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion } from "framer-motion";
import { RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sendRequest } from "@/lib/apiSend";
import { cn } from "@/lib/utils";
import { useApiStore, type ApiRun, type RunProblem } from "@/stores/apiStore";
import { ResponseDetails } from "./ResponseDetails";
import { RequestFailure, ResponseNotice, WaitingForResponse } from "./ResponseStates";

interface ResponsePanelProps {
  requestId: string;
  onFix: (fix: NonNullable<RunProblem["fix"]>) => void;
}

/** Until then the previous outcome stays, so that quick answers don't flash. */
const WAITING_AFTER_MS = 300;

/** The outcome of the latest send of a request. */
export const ResponsePanel = memo(function ResponsePanel({ requestId, onFix }: ResponsePanelProps) {
  const run = useApiStore((s) => s.runs[requestId]);
  const sending = run?.sending ?? false;
  const startedAt = run?.startedAt ?? 0;
  const [waiting, setWaiting] = useState(
    () => sending && Date.now() - startedAt > WAITING_AFTER_MS,
  );
  useEffect(() => {
    if (!sending) {
      setWaiting(false);
      return;
    }
    const timer = setTimeout(
      () => setWaiting(true),
      Math.max(0, startedAt + WAITING_AFTER_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [sending, startedAt]);

  const settled = useRef<ApiRun | undefined>(undefined);
  if (!sending) settled.current = run;

  if (run && sending && waiting) {
    return (
      <Appear key="waiting">
        <WaitingForResponse run={run} />
      </Appear>
    );
  }
  return (
    <Appear
      // A new response reuses the editor, which is slow to start.
      key={settled.current?.response ? "response" : (settled.current?.runId ?? "none")}
      className={cn("transition-opacity duration-150", sending && "opacity-60")}
      inert={sending}
    >
      <Outcome requestId={requestId} run={settled.current} onFix={onFix} />
    </Appear>
  );
});

function Appear({
  className,
  inert,
  children,
}: {
  className?: string;
  inert?: boolean;
  children: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="h-full"
    >
      <div inert={inert} className={cn("h-full", className)}>
        {children}
      </div>
    </motion.div>
  );
}

function Outcome({
  requestId,
  run,
  onFix,
}: ResponsePanelProps & { run: ApiRun | undefined }) {
  const activeTab = useApiStore((s) => s.responseTab);
  const setActiveTab = useApiStore((s) => s.setResponseTab);
  const runId = run?.runId;
  const saveFull = useCallback(
    (path: string) => invoke<void>("api_save_response", { runId, path }),
    [runId],
  );

  if (run?.problem) {
    const { kind, message, fix } = run.problem;
    if (kind === "failed") {
      return (
        <RequestFailure message={message}>
          <Button onClick={() => void sendRequest(requestId)}>
            <RotateCcw />
            Try again
          </Button>
        </RequestFailure>
      );
    }
    if (kind === "cancelled") {
      return (
        <ResponseNotice art="api" role="status" title="Stopped" description={message}>
          <Button variant="outline" onClick={() => void sendRequest(requestId)}>
            <Send />
            Send again
          </Button>
        </ResponseNotice>
      );
    }
    return (
      <ResponseNotice art="repair" role="alert" title="Not sent yet" description={message}>
        {fix && (
          <div className="flex flex-wrap justify-center gap-2.5">
            <Button onClick={() => onFix(fix)}>
              {fix === "variables" ? "Edit variables" : "Open auth"}
            </Button>
            {fix === "variables" && (
              <Button
                variant="outline"
                title="Send the names in braces as they are"
                onClick={() => void sendRequest(requestId, true)}
              >
                Send anyway
              </Button>
            )}
          </div>
        )}
      </ResponseNotice>
    );
  }

  if (!run?.response) {
    return (
      <section
        aria-label="Response"
        className="surface-card flex h-full flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <Send className="mb-2 size-6 text-muted-foreground" />
        <p className="font-display text-[17px] font-semibold">The answer shows up here</p>
        <p className="text-[13px] text-muted-foreground">
          Press Send, or Enter in the address.
        </p>
      </section>
    );
  }

  return (
    <ResponseDetails
      response={run.response}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      saveFull={saveFull}
      partialNote="Showing the first 5 MB. Save it as a file to get all of it."
    />
  );
}
