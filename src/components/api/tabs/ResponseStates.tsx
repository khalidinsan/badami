import { useEffect, useState, type ReactNode } from "react";
import { Art, type ArtName } from "@/components/ui/art";
import { ProgressBar } from "@/components/ui/progress";
import { explainFailure } from "@/lib/apiSend";
import type { ApiRun } from "@/stores/apiStore";

/** The response area while there is no response: a picture, what is going on, and what to do. */
export function ResponseNotice({
  art,
  title,
  description,
  children,
  role,
}: {
  art: ArtName;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <section aria-label="Response" className="surface-card flex h-full overflow-auto">
      <div
        role={role}
        className="m-auto flex w-full max-w-lg flex-col items-center gap-3 px-6 py-5 text-center [@media(max-height:760px)]:gap-2 [@media(max-height:760px)]:py-2"
      >
        <Art name={art} className="size-32 [@media(max-height:760px)]:size-20" />
        <div className="space-y-1">
          <h2 className="font-display text-xl font-bold">{title}</h2>
          {description && <p className="text-sm break-words text-ink-2">{description}</p>}
        </div>
        {children}
      </div>
    </section>
  );
}

const SLOW_AFTER_MS = 5000;

export function WaitingForResponse({ run }: { run: ApiRun }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  const { sent } = run;
  const elapsed = sent ? Math.max(0, now - sent.at) : 0;

  return (
    <ResponseNotice
      art="api"
      role="status"
      title={sent ? "Waiting for an answer" : "Getting ready"}
      description={
        sent ? (
          <>
            {/* Not read out again ten times a second */}
            <span aria-hidden className="tabular-nums">
              Sent {(elapsed / 1000).toFixed(1)} seconds ago to {sent.host}
            </span>
            <span className="sr-only">Sent to {sent.host}</span>
          </>
        ) : (
          "Filling in the variables"
        )
      }
    >
      <ProgressBar label="Waiting for an answer" className="max-w-64" />
      <p className="min-h-4 text-xs text-muted-foreground">
        {sent &&
          elapsed > SLOW_AFTER_MS &&
          `Taking longer than usual. It stops by itself after ${sent.timeoutSeconds} seconds.`}
      </p>
    </ResponseNotice>
  );
}

/** A request without an answer, in plain words, with the original error below. */
export function RequestFailure({ message, children }: { message: string; children?: ReactNode }) {
  const { title, advice } = explainFailure(message);
  return (
    <ResponseNotice art="repair" role="alert" title={title} description={advice}>
      <p className="max-h-28 w-full overflow-auto rounded-xl bg-well px-3 py-2 font-mono text-xs break-words text-ink-2 select-text">
        {message}
      </p>
      {children}
    </ResponseNotice>
  );
}
