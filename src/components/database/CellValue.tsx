import type { DbValue } from "@/lib/dbApi";

const MAX_LENGTH = 300;

/** A database value in a grid cell. NULL and an empty string look different. */
export function CellValue({ value }: { value: DbValue }) {
  if (value === null) return <span className="italic text-muted-foreground/50">NULL</span>;
  if (value === "") {
    return (
      <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">empty</span>
    );
  }
  if (typeof value === "boolean") {
    return <span className={value ? "text-green-500" : "text-red-500"}>{String(value)}</span>;
  }
  const text = String(value);
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}
