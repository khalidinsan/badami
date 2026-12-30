import type { ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { KeyValueEntry } from "@/types/api";

interface KeyValueTableProps {
  items: KeyValueEntry[];
  onChange: (items: KeyValueEntry[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** Sits beside Add */
  extraAction?: ReactNode;
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_32px_32px] items-center gap-2";
/** Looks like text until it is pointed at or edited */
const FIELD =
  "h-8 border-transparent bg-transparent px-2.5 md:text-[13px] hover:bg-well focus-visible:bg-card";

const BLANK: KeyValueEntry = { key: "", value: "", enabled: true };

export function KeyValueTable({
  items,
  onChange,
  keyPlaceholder = "Name",
  valuePlaceholder = "Value",
  extraAction,
}: KeyValueTableProps) {
  const rows = items.length > 0 ? items : [BLANK];

  const updateRow = (index: number, patch: Partial<KeyValueEntry>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <div>
      <div
        className={cn(
          COLUMNS,
          "border-b border-border pt-1 pb-2 text-xs font-medium text-muted-foreground",
        )}
      >
        <span className="px-2.5">{keyPlaceholder}</span>
        <span className="px-2.5">{valuePlaceholder}</span>
      </div>

      <div className="py-1">
        {rows.map((row, index) => {
          const name = row.key || `row ${index + 1}`;
          const field = cn(FIELD, !row.enabled && "text-muted-foreground");
          return (
            <div key={index} className={cn(COLUMNS, "group rounded-xl py-0.5")}>
              <Input
                value={row.key}
                onChange={(e) => updateRow(index, { key: e.target.value })}
                placeholder={keyPlaceholder}
                aria-label={`${keyPlaceholder} ${index + 1}`}
                className={field}
              />
              <Input
                value={row.value}
                onChange={(e) => updateRow(index, { value: e.target.value })}
                placeholder={valuePlaceholder}
                aria-label={`Value of ${name}`}
                className={field}
              />
              <Switch
                checked={row.enabled}
                onCheckedChange={(enabled) => updateRow(index, { enabled })}
                aria-label={`Send ${name}`}
                title={row.enabled ? "Sent" : "Not sent"}
              />
              {items.length > 0 && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="Remove"
                  onClick={() => onChange(items.filter((_, i) => i !== index))}
                  aria-label={`Remove ${name}`}
                  className="text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-danger-soft hover:text-danger-ink focus-visible:opacity-100"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onChange([...rows, BLANK])}
          className="text-blue-ink"
        >
          <Plus />
          Add
        </Button>
        {extraAction}
      </div>
    </div>
  );
}
