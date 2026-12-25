import {
  Play,
  TextCursorInput,
  Square,
  Save,
  Clock,
  Bookmark,
  Database,
  Download,
  FileSearch,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

interface QueryToolbarProps {
  onRun: () => void;
  onRunSelection: () => void;
  onStop: () => void;
  onExplain: () => void;
  onSave: () => void;
  onToggleHistory: () => void;
  onToggleSaved: () => void;
  status: "idle" | "running" | "stopping";
  /** False while the connection is lost */
  connected: boolean;
  /** Export of the visible result. Null when it has no rows. */
  exportResult: {
    /** Missing when running the statement again could change data */
    onExportAll?: () => void;
    onExportInserts: () => void;
    loadedRows: number;
  } | null;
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
  status,
  connected,
  exportResult,
  databases,
  databaseLabel,
  database,
  onDatabaseChange,
}: QueryToolbarProps) {
  const cannotRun = status !== "idle" || !connected;
  return (
    <div className="flex items-center gap-1 border-b border-white/10 px-2 py-1">
      {/* Run */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs text-green-400 hover:text-green-300"
        onClick={onRun}
        disabled={cannotRun}
        title="Run everything (Cmd+Enter)"
      >
        <Play className="h-3.5 w-3.5" />
        Run
      </Button>

      {/* Run Selection */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onRunSelection}
        disabled={cannotRun}
        title="Run selection (Cmd+Shift+Enter)"
      >
        <TextCursorInput className="h-3.5 w-3.5" />
        Run selection
      </Button>

      {/* Stop */}
      {status !== "idle" && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs text-red-400 hover:text-red-300"
          onClick={onStop}
          disabled={status === "stopping"}
        >
          <Square className="h-3 w-3" />
          {status === "stopping" ? "Stopping..." : "Stop"}
        </Button>
      )}

      {/* Explain */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs text-amber-400 hover:text-amber-300"
        onClick={onExplain}
        disabled={cannotRun}
        title="Show the query plan without running it (Cmd+E)"
      >
        <FileSearch className="h-3.5 w-3.5" />
        Explain
      </Button>

      <div className="mx-1 h-4 w-px bg-white/10" />

      {/* Save Query */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onSave}
        title="Save query (Cmd+S)"
      >
        <Save className="h-3.5 w-3.5" />
        Save
      </Button>

      {/* History */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onToggleHistory}
        title="Query history"
      >
        <Clock className="h-3.5 w-3.5" />
        History
      </Button>

      {/* Saved Queries */}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onToggleSaved}
        title="Saved queries"
      >
        <Bookmark className="h-3.5 w-3.5" />
        Saved
      </Button>

      <div className="flex-1" />

      {/* Export dropdown */}
      {exportResult && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs">
              <Download className="h-3.5 w-3.5" />
              Export
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={!exportResult.onExportAll || !connected}
              onClick={exportResult.onExportAll}
            >
              All rows as CSV or JSON...
            </DropdownMenuItem>
            <DropdownMenuItem onClick={exportResult.onExportInserts}>
              {exportResult.loadedRows.toLocaleString()} loaded{" "}
              {exportResult.loadedRows === 1 ? "row" : "rows"} as SQL INSERT...
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Database selector */}
      {databases.length > 0 && (
        <Select value={database ?? ""} onValueChange={onDatabaseChange}>
          <SelectTrigger
            className="h-7 w-[140px] border-white/10 text-xs"
            aria-label={`Run in ${databaseLabel}`}
          >
            <Database className="mr-1 h-3 w-3 shrink-0 text-muted-foreground" />
            <SelectValue placeholder={`Select ${databaseLabel}`} />
          </SelectTrigger>
          <SelectContent>
            {databases.map((d) => (
              <SelectItem key={d} value={d} className="text-xs">
                {d}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
