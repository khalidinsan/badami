import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

/** Parts of the panels next to the query editor. */
export function PanelHeader({
  title,
  onClose,
  closeLabel,
  children,
}: {
  title: string;
  onClose: () => void;
  closeLabel: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center pt-3 pr-2 pb-2 pl-4">
      <h2 className="min-w-0 flex-1 truncate font-display text-[17px] font-semibold">{title}</h2>
      {children}
      <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={closeLabel} title="Close">
        <X />
      </Button>
    </div>
  );
}

export function PanelSearch({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="relative mx-3 mb-2 shrink-0">
      <Search className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-8 rounded-full border-transparent bg-well pl-8 text-[13px] md:text-[13px]"
      />
    </div>
  );
}

export function PanelSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 px-2 py-2">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-9" />
      ))}
    </div>
  );
}
