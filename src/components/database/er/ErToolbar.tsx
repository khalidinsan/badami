import { Download, LayoutGrid, Maximize, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ErToolbarProps {
  onAutoLayout: () => void;
  onFitView: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  onExport: () => void;
  exporting: boolean;
  tableCount: number;
}

export function ErToolbar({
  onAutoLayout,
  onFitView,
  onRefresh,
  refreshing,
  onExport,
  exporting,
  tableCount,
}: ErToolbarProps) {
  return (
    <div className="flex items-center gap-1 border-b border-border px-2 py-1">
      <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={onAutoLayout}>
        <LayoutGrid className="h-3.5 w-3.5" />
        Auto layout
      </Button>
      <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={onFitView}>
        <Maximize className="h-3.5 w-3.5" />
        Fit
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onRefresh}
        disabled={refreshing}
      >
        <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        Refresh
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 gap-1 text-xs"
        onClick={onExport}
        disabled={exporting}
      >
        <Download className="h-3.5 w-3.5" />
        Export SVG...
      </Button>
      <div className="flex-1" />
      <span className="text-xs text-muted-foreground">
        {tableCount} table{tableCount === 1 ? "" : "s"}
      </span>
    </div>
  );
}
