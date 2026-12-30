import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { useSavedScroll } from "@/stores/projectViewStore";

/** The sheet that notes and pages are written on: a wide card with a calm column. */
export function DocumentCard({
  scroll,
  meta,
  children,
}: {
  scroll: ReturnType<typeof useSavedScroll>;
  /** Stays in view, so whether the text is saved is always visible */
  meta: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="surface-card @container h-full overflow-hidden">
      <div {...scroll} className="h-full overflow-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[48rem] flex-col">
          {/* Above the block handles of the editor */}
          <div className="sticky top-0 z-30 flex min-h-14 shrink-0 items-center gap-2.5 bg-card px-14 pt-4 pb-2">
            {meta}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

/** A message in place of the document, such as an error */
export function DocumentMessage({ children }: { children: ReactNode }) {
  return <div className="surface-card grid h-full place-items-center overflow-auto">{children}</div>;
}

export function DocumentSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className="surface-card h-full overflow-hidden">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="view-state-delayed mx-auto max-w-[48rem] space-y-4 px-14 pt-5">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-10 w-3/5 rounded-xl" />
        <div className="space-y-3 pt-4">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <div className="space-y-3 pt-4">
          <Skeleton className="h-5 w-1/4" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      </div>
    </div>
  );
}
