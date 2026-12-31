import { useEffect, useState } from "react";
import { ArrowDown, PackageOpen, Plus } from "lucide-react";
import { shortcutKeys } from "@/components/quick-access/api";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Keys } from "@/components/ui/keys";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { quickAddWindow } from "@/lib/quickAdd/window";

export function QuickAddButton() {
  return (
    <Button onClick={() => void quickAddWindow.show().catch((err) => toastError("Couldn't open Quick add", err))}>
      <Plus />
      Quick add
    </Button>
  );
}

export function EmptyShelf() {
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => {
    quickAddWindow.status().then(
      (status) => setShortcut(status.enabled && !status.problem ? status.shortcut : null),
      (err) => console.error("Couldn't read the shortcut of Quick add", err),
    );
  }, []);
  return (
    <div className="surface-card motion-page flex h-full flex-col items-center justify-center gap-4 overflow-y-auto p-6 text-center">
      <AppTile name="shelf" className="size-16" />
      <div className="space-y-1">
        <h2 className="font-display text-xl font-bold">Nothing to sort</h2>
        <p className="text-[13px] text-ink-2">Things you save without a day or a project wait here.</p>
      </div>
      {shortcut && (
        <p className="flex items-center gap-2 text-xs text-ink-2">
          <Keys keys={shortcutKeys(shortcut)} />
          from any app
        </p>
      )}
      <QuickAddButton />
    </div>
  );
}

/** The open item was sorted or deleted somewhere else. Nothing opens by itself, because somebody may be typing. */
export function GoneItem({ onNext, className }: { onNext: () => void; className?: string }) {
  return (
    <div role="status" className={className}>
      <EmptyState
        icon={PackageOpen}
        title="This is no longer on the Shelf"
        description="It was sorted or deleted in another window or on another computer."
        action={
          <Button size="sm" variant="secondary" onClick={onNext}>
            <ArrowDown />
            Open the next one
          </Button>
        }
      />
    </div>
  );
}

export function ShelfSkeleton() {
  return (
    <div role="status" aria-label="Loading the Shelf" className="view-state-delayed flex h-full gap-4">
      <div className="surface-card w-[clamp(240px,30%,316px)] shrink-0 p-2.5 @max-[720px]/shelf:w-full">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex h-14 items-center gap-3 px-2">
            <Skeleton className="size-10 shrink-0 rounded-xl" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3 rounded-full" style={{ width: `${50 + (i % 3) * 15}%` }} />
              <Skeleton className="h-2.5 w-20 rounded-full" />
            </div>
          </div>
        ))}
      </div>
      <div className="surface-card flex min-w-0 flex-1 flex-col gap-4 p-5 @max-[720px]/shelf:hidden">
        <Skeleton className="h-5 w-56 rounded-full" />
        <Skeleton className="min-h-0 flex-1 rounded-2xl" />
      </div>
    </div>
  );
}
