import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** A list that couldn't be loaded, in the place of its rows */
export function FailedLine({ text, onRetry, className }: { text: string; onRetry: () => void; className?: string }) {
  return (
    <div
      role="alert"
      className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2.5 text-[13px]", className)}
    >
      <CircleAlert className="size-4 shrink-0 text-danger" />
      <span className="min-w-24 flex-1">{text}</span>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        Try again
      </button>
    </div>
  );
}
