import { toast } from "sonner";

/** Readable text of anything thrown. Rust commands reject with plain strings. */
export function errorText(err: unknown): string {
  const text =
    err instanceof Error ? err.message : typeof err === "string" ? err : (JSON.stringify(err) ?? "");
  return text.replace(/^(Error: )+/, "").trim() || "Unknown error";
}

/**
 * Report a failed action: what failed as the title, why as the description.
 * Pass `retry` when trying again can help.
 */
export function toastError(title: string, err: unknown, retry?: () => void) {
  console.error(title, err);
  toast.error(title, {
    // Several screens can hit the same failure at once; say it once.
    id: title,
    description: errorText(err),
    duration: retry ? 10_000 : 6_000,
    action: retry && { label: "Retry", onClick: retry },
  });
}
