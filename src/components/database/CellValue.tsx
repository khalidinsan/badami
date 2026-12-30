import type { DbValue } from "@/lib/dbApi";

const MAX_LENGTH = 300;

/** A database value in a grid cell. NULL and an empty string look different. */
export function CellValue({ value }: { value: DbValue }) {
  if (value === null) return <span className="text-xs text-muted-foreground/70 italic">NULL</span>;
  if (value === "") {
    return (
      <span className="rounded-md bg-track px-1.5 py-0.5 text-[11px] text-muted-foreground">empty</span>
    );
  }
  if (typeof value === "boolean") {
    return <span className={value ? "text-success-ink" : "text-ink-2"}>{String(value)}</span>;
  }
  const text = String(value);
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}
