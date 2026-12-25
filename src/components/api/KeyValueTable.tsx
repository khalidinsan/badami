import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import type { KeyValueEntry } from "@/types/api";

interface KeyValueTableProps {
  items: KeyValueEntry[];
  onChange: (items: KeyValueEntry[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}

const BLANK: KeyValueEntry = { key: "", value: "", enabled: true };

export function KeyValueTable({
  items,
  onChange,
  keyPlaceholder = "Key",
  valuePlaceholder = "Value",
}: KeyValueTableProps) {
  const rows = items.length > 0 ? items : [BLANK];

  const updateRow = (index: number, patch: Partial<KeyValueEntry>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-1">
      <div className="grid grid-cols-[28px_1fr_1fr_28px] gap-1 px-1 text-[11px] font-medium text-muted-foreground">
        <span />
        <span>{keyPlaceholder}</span>
        <span>{valuePlaceholder}</span>
        <span />
      </div>

      {rows.map((row, index) => {
        const name = row.key || `row ${index + 1}`;
        return (
          <div
            key={index}
            className="group grid grid-cols-[28px_1fr_1fr_28px] items-center gap-1"
          >
            <Checkbox
              checked={row.enabled}
              onCheckedChange={(checked) => updateRow(index, { enabled: !!checked })}
              aria-label={`Send ${name}`}
              className="h-4 w-4"
            />
            <Input
              value={row.key}
              onChange={(e) => updateRow(index, { key: e.target.value })}
              placeholder={keyPlaceholder}
              aria-label={`${keyPlaceholder} ${index + 1}`}
              className="h-7 border-white/10 bg-white/5 text-xs"
            />
            <Input
              value={row.value}
              onChange={(e) => updateRow(index, { value: e.target.value })}
              placeholder={valuePlaceholder}
              aria-label={`Value of ${name}`}
              className="h-7 border-white/10 bg-white/5 text-xs"
            />
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => onChange(items.filter((_, i) => i !== index))}
                aria-label={`Remove ${name}`}
                className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        );
      })}

      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...rows, BLANK])}
        className="h-7 gap-1 text-xs text-muted-foreground"
      >
        <Plus className="h-3 w-3" />
        Add
      </Button>
    </div>
  );
}
