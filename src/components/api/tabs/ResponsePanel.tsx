import { memo, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CircleSlash } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { sendRequest } from "@/lib/apiSend";
import { useApiStore, type RunProblem } from "@/stores/apiStore";
import { ResponseDetails } from "./ResponseDetails";

interface ResponsePanelProps {
  requestId: string;
  onFix: (fix: NonNullable<RunProblem["fix"]>) => void;
}

/** The outcome of the latest send of a request. */
export const ResponsePanel = memo(function ResponsePanel({ requestId, onFix }: ResponsePanelProps) {
  const run = useApiStore((s) => s.runs[requestId]);
  const activeTab = useApiStore((s) => s.responseTab);
  const setActiveTab = useApiStore((s) => s.setResponseTab);
  const runId = run?.runId;
  const saveFull = useCallback(
    (path: string) => invoke<void>("api_save_response", { runId, path }),
    [runId],
  );

  if (run?.sending) {
    return (
      <div role="status" className="flex h-full flex-col items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-[#007AFF] border-t-transparent" />
        <p className="mt-3 text-sm text-muted-foreground">Sending request...</p>
      </div>
    );
  }

  if (run?.problem) {
    const { kind, message, fix } = run.problem;
    if (kind === "cancelled") {
      return <EmptyState icon={CircleSlash} title="Cancelled" description={message} />;
    }
    return (
      <ErrorState
        title={kind === "blocked" ? "Request not sent" : "Request failed"}
        error={message}
        onRetry={kind === "failed" ? () => void sendRequest(requestId) : undefined}
        action={
          fix && (
            <>
              <Button size="sm" className="h-8 text-xs" onClick={() => onFix(fix)}>
                {fix === "variables" ? "Edit variables" : "Open Auth"}
              </Button>
              {fix === "variables" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  title="Send the names in braces as they are"
                  onClick={() => void sendRequest(requestId, true)}
                >
                  Send anyway
                </Button>
              )}
            </>
          )
        }
      />
    );
  }

  if (!run?.response) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Hit Send to get a response
      </div>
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
});
