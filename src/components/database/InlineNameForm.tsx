import { useState } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** A name to type in place. Enter saves, Escape leaves. */
export function InlineNameForm({
  label,
  submitLabel,
  initial = "",
  busy,
  onSubmit,
  onCancel,
  className,
}: {
  label: string;
  /** Such as "Rename", for screen readers */
  submitLabel: string;
  initial?: string;
  busy?: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const [name, setName] = useState(initial);
  const [missing, setMissing] = useState(false);
  return (
    <form
      className={cn("flex min-w-0 flex-1 items-center gap-1", className)}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const next = name.trim();
        if (!next) return setMissing(true);
        if (next === initial) return onCancel();
        onSubmit(next);
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // A tree around it must not take letters or arrows
        e.stopPropagation();
        if (e.key !== "Escape") return;
        e.preventDefault();
        onCancel();
      }}
    >
      <Input
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setMissing(false);
        }}
        placeholder={missing ? `Type a ${label.toLowerCase()}` : label}
        aria-label={label}
        aria-invalid={missing || undefined}
        autoComplete="off"
        className="h-8 min-w-0 flex-1 text-[13px]"
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button type="submit" size="icon-sm" className="size-7" aria-label={submitLabel}>
        {busy ? <Spinner /> : <Check />}
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-7" onClick={onCancel} aria-label="Cancel">
        <X />
      </Button>
    </form>
  );
}
