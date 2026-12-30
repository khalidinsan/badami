import type { ReactNode } from "react";
import { CloseButton } from "@/components/ui/dialog";
import { SearchField } from "@/components/ui/field";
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
    <div className="flex shrink-0 items-center gap-1 pt-3.5 pr-3 pb-2.5 pl-4">
      <h2 className="min-w-0 flex-1 truncate font-display text-[17px] font-semibold">{title}</h2>
      {children}
      <CloseButton label={closeLabel} onClick={onClose} />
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
    <SearchField
      value={value}
      onChange={onChange}
      label={label}
      className="mx-3 mb-2 shrink-0 [&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-[13px]"
    />
  );
}

export function PanelSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-4 px-2.5 py-2.5">
      {[62, 84, 50, 76].map((width) => (
        <Skeleton key={width} className="h-2.5 rounded-full" style={{ width: `${width}%` }} />
      ))}
    </div>
  );
}
