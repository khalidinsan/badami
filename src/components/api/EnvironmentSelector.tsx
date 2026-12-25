import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ApiEnvironmentRow } from "@/types/db";

interface EnvironmentSelectorProps {
  environments: ApiEnvironmentRow[];
  activeId: string | null;
  onSelect: (id: string | null) => void;
}

const ENV_COLORS: Record<string, string> = {
  Production: "#ef4444",
  Staging: "#f59e0b",
  Development: "#22c55e",
  Local: "#3b82f6",
};

export function EnvironmentDot({ name }: { name: string }) {
  return (
    <span
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ backgroundColor: ENV_COLORS[name] || "#6b7280" }}
    />
  );
}

/** Radix doesn't allow an empty value. */
const NONE = "none";

export function EnvironmentSelector({
  environments,
  activeId,
  onSelect,
}: EnvironmentSelectorProps) {
  if (environments.length === 0) {
    return <span className="text-[11px] text-muted-foreground">No environments</span>;
  }

  return (
    <Select value={activeId ?? NONE} onValueChange={(id) => onSelect(id === NONE ? null : id)}>
      <SelectTrigger
        className="h-6 w-36 border-white/10 bg-white/5 text-[11px]"
        aria-label="Environment"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>
          <span className="text-xs text-muted-foreground">No environment</span>
        </SelectItem>
        {environments.map((env) => (
          <SelectItem key={env.id} value={env.id}>
            <div className="flex items-center gap-1.5">
              <EnvironmentDot name={env.name} />
              <span className="text-xs">{env.name}</span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
