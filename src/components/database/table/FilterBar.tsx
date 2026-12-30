import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { FilterOperator, TableQuery } from "@/lib/dbApi";

type Filter = NonNullable<TableQuery["filter"]>;

export const FILTER_LABELS: Record<FilterOperator, string> = {
  equals: "Equals",
  not_equals: "Doesn't equal",
  contains: "Contains",
  starts_with: "Starts with",
  gt: "Greater than",
  lt: "Less than",
  is_null: "Is NULL",
  is_not_null: "Is NOT NULL",
};

export const filterNeedsValue = (operator: FilterOperator) =>
  operator !== "is_null" && operator !== "is_not_null";

/** Edits a draft. Nothing reaches the table until Apply. */
export function FilterBar({
  applied,
  columns,
  onApply,
  onClear,
}: {
  applied: Filter | null;
  columns: string[];
  onApply: (filter: Filter) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState<Filter>(
    applied ?? { column: "", operator: "contains", value: "" },
  );
  const { column, operator, value } = draft;
  const needsValue = filterNeedsValue(operator);
  const complete =
    column !== "" &&
    (!needsValue || value !== "" || operator === "equals" || operator === "not_equals");

  return (
    <form
      className="mx-4 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-2xl bg-well p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (complete) onApply(needsValue ? draft : { ...draft, value: "" });
      }}
    >
      <Select value={column} onValueChange={(v) => setDraft({ ...draft, column: v })}>
        <SelectTrigger size="sm" aria-label="Column" className="w-[160px] text-[13px]">
          <SelectValue placeholder="Column" />
        </SelectTrigger>
        <SelectContent>
          {columns.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={operator}
        onValueChange={(v) => setDraft({ ...draft, operator: v as FilterOperator })}
      >
        <SelectTrigger size="sm" aria-label="Condition" className="w-[150px] text-[13px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(FILTER_LABELS).map(([key, label]) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {needsValue && (
        <Input
          aria-label="Value"
          className="h-8 w-48 text-[13px] md:text-[13px]"
          value={value}
          onChange={(e) => setDraft({ ...draft, value: e.target.value })}
          placeholder="Value"
        />
      )}
      <Button type="submit" size="sm" variant="secondary" disabled={!complete}>
        Apply
      </Button>
      {applied && (
        <Button type="button" size="sm" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      )}
    </form>
  );
}
