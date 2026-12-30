import { useState } from "react";
import {
  Bookmark,
  BookmarkPlus,
  FileSearch,
  History,
  Play,
  Square,
  TextCursorInput,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DatabaseSelect } from "@/components/database/DatabaseSelect";
import { Elapsed } from "@/components/database/elapsed";
import { cn } from "@/lib/utils";

interface QueryToolbarProps {
  onRun: () => void;
  onRunSelection: () => void;
  hasSelection: boolean;
  /** Run selection was asked for without one, so its button says what is missing */
  needsSelection: boolean;
  onStop: () => void;
  onExplain: () => void;
  onSave: () => void;
  onToggleHistory: () => void;
  onToggleSaved: () => void;
  /** The side panel that is open */
  panel: "history" | "saved" | "save" | null;
  status: "idle" | "running" | "stopping";
  /** When the running script began */
  startedAt?: number;
  /** False while the connection is lost */
  connected: boolean;
  /** Empty for engines without a choice */
  databases: string[];
  databaseLabel: "database" | "schema";
  database?: string;
  onDatabaseChange: (database: string) => void;
}

export function QueryToolbar({
  onRun,
  onRunSelection,
  hasSelection,
  needsSelection,
  onStop,
  onExplain,
  onSave,
  onToggleHistory,
  onToggleSaved,
  panel,
  status,
  startedAt,
  connected,
  databases,
  databaseLabel,
  database,
  onDatabaseChange,
}: QueryToolbarProps) {
  const running = status !== "idle";
  const savedOpen = panel === "saved" || panel === "save";
  const cannotRun = running || !connected;
  const [selectionTip, setSelectionTip] = useState(false);
  return (
    <div className="@container shrink-0">
      <div className="flex flex-wrap items-center gap-1 pb-3">
        <Tip label="Run everything" keys="⌘↵" side="bottom">
          <Button size="sm" className="mr-1" onClick={onRun} loading={running} disabled={cannotRun}>
            <Play />
            {running ? <>Running {startedAt !== undefined && <Elapsed since={startedAt} />}</> : "Run"}
          </Button>
        </Tip>

        {running && (
          <Button
            variant="destructive"
            size="sm"
            onClick={onStop}
            loading={status === "stopping"}
          >
            <Square />
            {status === "stopping" ? "Stopping" : "Stop"}
          </Button>
        )}

        <Tooltip open={selectionTip || needsSelection} onOpenChange={setSelectionTip}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              onClick={onRunSelection}
              disabled={cannotRun}
              aria-disabled={!hasSelection || undefined}
              className="aria-disabled:opacity-50"
            >
              <TextCursorInput />
              <Label>Run selection</Label>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" keys={hasSelection ? "⇧⌘↵" : undefined}>
            {hasSelection ? "Run what is selected" : "Select the SQL you want to run first"}
          </TooltipContent>
        </Tooltip>
        <Tip label="Show the plan without running it" keys="⌘E" side="bottom">
          <Button variant="ghost" size="sm" onClick={onExplain} disabled={cannotRun}>
            <FileSearch />
            <Label>Explain</Label>
          </Button>
        </Tip>
        {!connected && (
          <span className="px-1 text-xs text-warning-ink">Reconnect to run queries</span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Tip label="Save the query" keys="⌘S" side="bottom">
            <Button variant="ghost" size="sm" onClick={onSave}>
              <BookmarkPlus />
              <Label>Save</Label>
            </Button>
          </Tip>
          <Button
            variant={panel === "history" ? "outline" : "ghost"}
            className={cn(panel === "history" && "text-blue-ink")}
            size="sm"
            onClick={onToggleHistory}
            aria-pressed={panel === "history"}
          >
            <History />
            <Label>History</Label>
          </Button>
          <Button
            variant={savedOpen ? "outline" : "ghost"}
            className={cn(savedOpen && "text-blue-ink")}
            size="sm"
            onClick={onToggleSaved}
            aria-pressed={savedOpen}
          >
            <Bookmark />
            <Label>Saved</Label>
          </Button>

          {databases.length > 0 && (
            <DatabaseSelect
              kind={databaseLabel}
              names={databases}
              value={database}
              onChange={onDatabaseChange}
              label={`Run in ${databaseLabel}`}
              className="elev-card ml-1 max-w-[180px] rounded-full border-transparent text-[13px]"
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Only the icon in a narrow toolbar. Screen readers still get the words. */
function Label({ children }: { children: string }) {
  return <span className="@max-2xl:sr-only">{children}</span>;
}
