import { Circle, Loader2 } from "lucide-react";
import type { IdeTab } from "@/stores/ideStore";

interface IdeStatusBarProps {
  tab: IdeTab | undefined;
  line: number;
  col: number;
}

export function IdeStatusBar({ tab, line, col }: IdeStatusBarProps) {
  return (
    <div className="flex h-6 shrink-0 items-center justify-between gap-3 bg-[#007ACC] px-2 text-[11px] text-white">
      {tab && (
        <>
          <span className="truncate">{tab.path}</span>
          <div className="flex shrink-0 items-center gap-3">
            <span className="flex items-center gap-1" role="status">
              {tab.saving ? (
                <>
                  <Loader2 className="size-3 animate-spin" /> Saving...
                </>
              ) : tab.isDirty ? (
                <>
                  <Circle className="size-2 fill-white" /> Unsaved
                </>
              ) : (
                "Saved"
              )}
            </span>
            <span>
              Ln {line}, Col {col}
            </span>
            <span>{tab.language}</span>
          </div>
        </>
      )}
    </div>
  );
}
