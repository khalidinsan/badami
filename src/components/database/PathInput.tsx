import type { ComponentProps } from "react";
import { FolderOpen } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A path to type, or to choose with Browse inside the field. */
export function PathInput({
  onBrowse,
  className,
  disabled,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { onBrowse: () => void }) {
  return (
    <div className="relative">
      <Input
        spellCheck={false}
        autoComplete="off"
        placeholder="No file chosen"
        {...props}
        disabled={disabled}
        className={cn("pr-24 text-[13px]", props.value && "font-mono", className)}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={onBrowse}
        className="absolute inset-y-1 right-1 flex items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <FolderOpen className="size-3.5" />
        Browse
      </button>
    </div>
  );
}
