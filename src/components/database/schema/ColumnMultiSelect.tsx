import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { SearchField } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverRow, PopoverRows, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { listTrigger } from "./ListField";

/** Pick columns of an index. The order of picking is the order in the index. */
export function ColumnMultiSelect({
  columns,
  value,
  onChange,
  invalid,
  className,
}: {
  columns: { name: string; type?: string }[];
  value: string[];
  onChange: (value: string[]) => void;
  invalid?: boolean;
  className?: string;
}) {
  const [term, setTerm] = useState("");
  const shown = columns.filter((c) => c.name.toLowerCase().includes(term.trim().toLowerCase()));
  return (
    <Popover modal onOpenChange={() => setTerm("")}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Index columns"
          aria-invalid={invalid || undefined}
          className={cn(listTrigger, className)}
        >
          <span className={cn("truncate", value.length === 0 && "text-muted-foreground")}>
            {value.join(", ") || "Choose columns"}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-ink-2 transition-transform duration-200 ease-out-quint group-data-[state=open]/list:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="w-60 min-w-(--radix-popper-anchor-width) overflow-hidden p-1.5">
        <SearchField
          value={term}
          onChange={setTerm}
          label="Find a column"
          autoFocus
          className="pb-1.5 [&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
        />
        <PopoverRows>
          <div className="max-h-56 overflow-y-auto overscroll-contain">
            {shown.map(({ name, type }) => (
              <PopoverRow
                key={name}
                mark="checkbox"
                checked={value.includes(name)}
                value={type}
                onClick={() => onChange(value.includes(name) ? value.filter((v) => v !== name) : [...value, name])}
              >
                {name}
              </PopoverRow>
            ))}
            {shown.length === 0 && (
              <p className="px-2.5 py-3 text-center text-xs text-muted-foreground">
                {term ? `No column matches “${term}”` : "Add a column first"}
              </p>
            )}
          </div>
        </PopoverRows>
        {value.length > 0 && (
          <div className="flex justify-between gap-3 border-t border-border px-2.5 pt-2 pb-1 text-xs text-muted-foreground">
            <span className="truncate">{value.join(", ")}</span>
            <span className="shrink-0">{value.length === 1 ? "1 column" : `${value.length} columns`}</span>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
