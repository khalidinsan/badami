import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapse, RefreshIcon } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { errorText } from "@/lib/errors";
import type { usePlanningStore } from "@/stores/planningStore";
import { useState } from "react";

type Part = keyof ReturnType<typeof usePlanningStore.getState>["errors"];

/**
 * One message for the whole page. When only one part failed, it says which. The parts below
 * keep what they had.
 */
export function FailedStrip({
  errors,
  names,
  load,
}: {
  errors: Partial<Record<Part, unknown>>;
  /** The parts on this page, such as "this day" */
  names: Partial<Record<Part, string>>;
  load: (part: Part) => Promise<void>;
}) {
  const parts = Object.keys(names) as Part[];
  const failed = parts.filter((part) => errors[part]);
  const [retrying, setRetrying] = useState<Part[] | null>(null);
  // While it tries again the errors are gone, and the strip stays
  const shown = failed.length > 0 ? failed : (retrying ?? []);
  const [last, setLast] = useState<{ title: string; reason: string } | null>(null);
  const title = shown.length === 1 ? `Couldn't load ${names[shown[0]]}` : "Couldn't load your plan";
  const reason = failed.length > 0 ? errorText(errors[failed[0]]) : (last?.reason ?? "");
  if (failed.length > 0 && (last?.title !== title || last.reason !== reason)) setLast({ title, reason });

  const retry = async () => {
    setRetrying(failed);
    await Promise.all(failed.map(load));
    setRetrying(null);
  };

  return (
    <Collapse open={shown.length > 0} className="shrink-0 px-6">
      <div role="alert" className="surface-card mb-4 flex items-center gap-3 py-2.5 pr-3 pl-3">
        <Plate icon={TriangleAlert} tone="danger" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-[18px] font-semibold">{last?.title ?? title}</p>
          <p className="text-xs leading-4 text-ink-2">{reason}</p>
        </div>
        <Button size="sm" variant="secondary" disabled={!!retrying} onClick={() => void retry()}>
          <RefreshIcon busy={!!retrying} />
          {retrying ? "Trying again" : "Try again"}
        </Button>
      </div>
    </Collapse>
  );
}
