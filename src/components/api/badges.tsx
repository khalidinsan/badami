import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const METHOD_VARIANTS: Record<string, "success" | "default" | "warning" | "destructive"> = {
  GET: "success",
  POST: "default",
  PUT: "warning",
  PATCH: "warning",
  DELETE: "destructive",
};
const SHORT_NAMES: Record<string, string> = { DELETE: "DEL", OPTIONS: "OPT" };

export function MethodBadge({
  method,
  short,
  className,
}: {
  method: string;
  /** Fits narrow lists */
  short?: boolean;
  className?: string;
}) {
  return (
    <Badge
      variant={METHOD_VARIANTS[method] ?? "secondary"}
      className={cn("font-semibold", short && "px-1.5 text-[11px]", className)}
      title={short ? method : undefined}
    >
      {short ? (SHORT_NAMES[method] ?? method) : method}
    </Badge>
  );
}

/** What the first digit of a status means */
const STATUS_KINDS: Record<
  string,
  { variant: "success" | "default" | "warning" | "destructive"; words: string; console: string }
> = {
  "2": { variant: "success", words: "Success", console: "bg-[#7de6be] text-[#06251a]" },
  "3": { variant: "default", words: "Redirect", console: "bg-[#a9cbff] text-[#0b1f4d]" },
  "4": { variant: "warning", words: "Client error", console: "bg-[#ffc98f] text-[#3d2100]" },
  "5": { variant: "destructive", words: "Server error", console: "bg-[#ffa3a6] text-[#3b0c0f]" },
};

/** A small status for lists. Null means that there was no answer. */
export function StatusBadge({ status }: { status: number | null }) {
  const kind = STATUS_KINDS[String(status)[0]];
  return (
    <Badge
      variant={status ? (kind?.variant ?? "secondary") : "destructive"}
      className="font-semibold tabular-nums"
      title={status ? kind?.words : "No answer"}
    >
      {status || "Failed"}
    </Badge>
  );
}

/** The status of a response, on the dark console card. */
export function ResponseStatus({ status, text }: { status: number; text: string }) {
  const kind = STATUS_KINDS[String(status)[0]];
  return (
    <span
      className={cn(
        "inline-flex h-[26px] shrink-0 items-center rounded-full px-2.5 text-[13px] font-semibold whitespace-nowrap",
        kind?.console ?? "bg-white/15 text-white",
      )}
    >
      {status} {text || kind?.words}
    </span>
  );
}
