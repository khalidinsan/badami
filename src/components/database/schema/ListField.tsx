import { useState, type ReactNode } from "react";
import { ChevronDown, CornerDownLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FieldControl } from "@/components/ui/field";
import { SearchField } from "@/components/ui/field";
import type { IconLike } from "@/components/ui/plate";
import { Popover, PopoverContent, PopoverLabel, PopoverRow, PopoverRows, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface ListItem {
  value: string;
  hint?: string;
  icon?: IconLike;
}
export interface ListGroup {
  label?: string;
  items: ListItem[];
}

export const listTrigger =
  "group/list flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-xl border border-input bg-card px-2.5 text-left text-[13px] outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring active:scale-100 aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring";

/** A list with a search. With `typed`, Enter also takes words that are not in it. */
export function ListField({
  label,
  value,
  onChange,
  groups,
  selected = value,
  placeholder,
  search,
  typed,
  note,
  onRetry,
  mono,
  className,
  control,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  groups: ListGroup[];
  /** The item with the tick, when it isn't simply the value */
  selected?: string;
  placeholder: string;
  search: string;
  typed?: boolean;
  /** In place of an empty list, or below it */
  note?: ReactNode;
  onRetry?: () => void;
  mono?: boolean;
  className?: string;
  control?: Partial<FieldControl>;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const text = term.trim();
  const shown = groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.value.toLowerCase().includes(text.toLowerCase())),
    }))
    .filter((group) => group.items.length > 0);
  const first = shown[0]?.items[0];
  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTerm("");
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} {...control} className={cn(listTrigger, className)}>
          <span className={cn("truncate", value ? mono && "font-mono text-xs" : "text-muted-foreground")}>
            {value || placeholder}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-ink-2 transition-transform duration-200 ease-out-quint group-data-[state=open]/list:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="flex max-h-[min(22rem,var(--radix-popper-available-height))] w-64 min-w-(--radix-popper-anchor-width) flex-col overflow-hidden p-1.5"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" || !(e.target instanceof HTMLInputElement)) return;
          e.preventDefault();
          e.currentTarget.querySelector<HTMLElement>("[data-row]")?.focus();
        }}
      >
        <form
          className="shrink-0 pb-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (first) choose(first.value);
            else if (typed && text) choose(text);
          }}
        >
          <SearchField
            value={term}
            onChange={setTerm}
            label={search}
            autoFocus
            className="[&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
          />
        </form>
        <PopoverRows className="" >
          <div className="max-h-60 overflow-y-auto overscroll-contain">
            {shown.map((group, i) => (
              <div key={group.label ?? i} role="group" aria-label={group.label}>
                {group.label && <PopoverLabel>{group.label}</PopoverLabel>}
                {group.items.map((item) => (
                  <PopoverRow
                    key={item.value}
                    icon={item.icon}
                    value={item.hint}
                    checked={item.value === selected}
                    onClick={() => choose(item.value)}
                  >
                    <span className={cn(mono && "font-mono text-xs")}>{item.value}</span>
                  </PopoverRow>
                ))}
              </div>
            ))}
            {!first && typed && text && (
              <PopoverRow icon={CornerDownLeft} onClick={() => choose(text)}>
                Use “{text}”
              </PopoverRow>
            )}
            {!first && !(typed && text) && !note && (
              <p className="px-2.5 py-3 text-center text-xs text-muted-foreground">
                {text ? `Nothing matches “${text}”` : "Nothing to choose from"}
              </p>
            )}
          </div>
        </PopoverRows>
        {note && (
          <div className="flex shrink-0 items-center justify-between gap-2 px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">
            <span>{note}</span>
            {onRetry && (
              <Button size="sm" variant="secondary" className="h-7" onClick={onRetry}>
                Try again
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
