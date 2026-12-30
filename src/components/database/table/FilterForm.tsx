import { useRef, useState } from "react";
import {
  Ban,
  CaseSensitive,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Equal,
  EqualNot,
  TextAlignStart,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { showFirstError } from "@/components/ui/motion";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { FilterOperator, TableQuery } from "@/lib/dbApi";
import { cn } from "@/lib/utils";

type Filter = NonNullable<TableQuery["filter"]>;

export const FILTER_LABELS: Record<FilterOperator, string> = {
  equals: "Equals",
  not_equals: "Doesn't equal",
  contains: "Contains",
  starts_with: "Starts with",
  gt: "Greater than",
  lt: "Less than",
  is_null: "Is NULL",
  is_not_null: "Is not NULL",
};

const ICONS: Record<FilterOperator, typeof Equal> = {
  equals: Equal,
  not_equals: EqualNot,
  contains: CaseSensitive,
  starts_with: TextAlignStart,
  gt: ChevronRight,
  lt: ChevronLeft,
  is_null: Ban,
  is_not_null: CircleCheck,
};

export const filterNeedsValue = (operator: FilterOperator) =>
  operator !== "is_null" && operator !== "is_not_null";

/** Edits a draft. Nothing reaches the table until Apply. */
export function FilterForm({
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
  /** Apply was pressed too early */
  const [checked, setChecked] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { column, operator, value } = draft;
  const needsValue = filterNeedsValue(operator);
  const columnError = column === "" ? "Choose a column" : undefined;
  const valueError =
    needsValue && value === "" && operator !== "equals" && operator !== "not_equals"
      ? "Type a value"
      : undefined;

  return (
    <form
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        if (columnError || valueError) {
          setChecked(true);
          requestAnimationFrame(() => showFirstError(form.current));
          return;
        }
        onApply(needsValue ? draft : { ...draft, value: "" });
      }}
    >
      <div className="mb-2 flex h-7 items-center justify-between">
        <h3 className="text-[13px] font-semibold">Filter rows</h3>
        {applied && (
          <Button type="button" size="sm" variant="ghost" className="-mr-2 h-7" onClick={onClear}>
            <X />
            Clear
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <Field label="Column" error={checked && columnError} className="w-[136px] flex-1">
          {(control) => (
            <Select value={column} onValueChange={(v) => setDraft({ ...draft, column: v })}>
              <SelectTrigger {...control} className="w-full text-[13px]">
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
          )}
        </Field>
        <Field label="Condition" className="w-[150px]">
          {(control) => (
            <Select
              value={operator}
              onValueChange={(v) => setDraft({ ...draft, operator: v as FilterOperator })}
            >
              <SelectTrigger {...control} className="w-full text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(FILTER_LABELS) as FilterOperator[]).flatMap((key) => [
                  key === "is_null" && <SelectSeparator key="line" />,
                  <SelectItem key={key} value={key} icon={ICONS[key]}>
                    {FILTER_LABELS[key]}
                  </SelectItem>,
                ])}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field
          label="Value"
          error={checked && valueError}
          className={cn("w-[110px] transition-opacity duration-150", !needsValue && "pointer-events-none opacity-0")}
        >
          {(control) => (
            <Input
              {...control}
              className="text-[13px]"
              value={value}
              tabIndex={needsValue ? undefined : -1}
              aria-hidden={!needsValue || undefined}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            />
          )}
        </Field>
        <Button type="submit" className="mt-[22px]">
          Apply
        </Button>
      </div>
    </form>
  );
}
