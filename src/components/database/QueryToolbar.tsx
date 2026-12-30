import {
  Bookmark,
  BookmarkPlus,
  Database,
  FileSearch,
  History,
  Play,
  Square,
  TextCursorInput,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Elapsed } from "@/components/database/elapsed";
import { cn } from "@/lib/utils";

interface QueryToolbarProps {
  onRun: () => void;
  onRunSelection: () => void;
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
  databaseLabel: string;
  database?: string;
  onDatabaseChange: (database: string) => void;
}

export function QueryToolbar({
  onRun,
  onRunSelection,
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
  return (
    <div className="@container shrink-0">
      <div className="flex flex-wrap items-center gap-1 pb-3">
        <Button
          size="sm"
          className="mr-1"
          onClick={onRun}
          loading={running}
          disabled={cannotRun}
          title="Run everything (Cmd+Enter)"
        >
          <Play />
          {running ? <>Running {startedAt !== undefined && <Elapsed since={startedAt} />}</> : "Run"}
        </Button>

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

        <Button
          variant="ghost"
          size="sm"
          onClick={onRunSelection}
          disabled={cannotRun}
          title="Run selection (Cmd+Shift+Enter)"
        >
          <TextCursorInput />
          <Label>Run selection</Label>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onExplain}
          disabled={cannotRun}
          title="Show the query plan without running it (Cmd+E)"
        >
          <FileSearch />
          <Label>Explain</Label>
        </Button>
        {!connected && (
          <span className="px-1 text-xs text-warning-ink">Reconnect to run queries</span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onSave} title="Save query (Cmd+S)">
            <BookmarkPlus />
            <Label>Save</Label>
          </Button>
          <Button
            variant={panel === "history" ? "outline" : "ghost"}
            className={cn(panel === "history" && "text-blue-ink")}
            size="sm"
            onClick={onToggleHistory}
            aria-pressed={panel === "history"}
            title="Query history"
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
            title="Saved queries"
          >
            <Bookmark />
            <Label>Saved</Label>
          </Button>

          {databases.length > 0 && (
            <Select value={database ?? ""} onValueChange={onDatabaseChange}>
              <SelectTrigger
                size="sm"
                className="elev-card ml-1 max-w-[180px] rounded-full border-transparent text-[13px]"
                aria-label={`Run in ${databaseLabel}`}
                title={`Run in this ${databaseLabel}`}
              >
                <Database className="text-muted-foreground" />
                <span className="min-w-0 truncate">
                  <SelectValue placeholder={`Select a ${databaseLabel}`} />
                </span>
              </SelectTrigger>
              <SelectContent>
                {databases.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
