import type { IdeTab } from "@/stores/ideStore";
import { languageName } from "../files/format";
import { SaveState } from "../files/SaveState";

interface IdeStatusBarProps {
  tab: IdeTab | undefined;
  line: number;
  col: number;
}

export function IdeStatusBar({ tab, line, col }: IdeStatusBarProps) {
  return (
    // Room on the right for the floating AI button
    <div className="flex h-8 shrink-0 items-center gap-4 border-t border-border pr-20 pl-4 text-xs text-muted-foreground">
      {tab ? (
        <>
          <SaveState key={tab.path} saving={tab.saving} dirty={tab.isDirty} />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={tab.path}>
            {tab.path}
          </span>
          <span className="shrink-0 tabular-nums">
            Line {line}, column {col}
          </span>
          <span className="shrink-0">{languageName(tab.language)}</span>
        </>
      ) : (
        <span>No file open</span>
      )}
    </div>
  );
}
