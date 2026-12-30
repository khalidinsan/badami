import { Download, LayoutGrid, Maximize } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RefreshIcon } from "@/components/ui/motion";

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
    <div className="flex shrink-0 flex-wrap items-center gap-1 px-5 pt-3 pb-2">
      <h2 className="mr-3 font-display text-[17px] font-semibold">
        {tableCount.toLocaleString()} {tableCount === 1 ? "table" : "tables"}
      </h2>
      {tableCount > 0 && (
        <>
          <Button variant="ghost" size="sm" onClick={onAutoLayout}>
            <LayoutGrid />
            Auto layout
          </Button>
          <Button variant="ghost" size="sm" onClick={onFitView}>
            <Maximize />
            Fit
          </Button>
        </>
      )}
      <Button variant="ghost" size="sm" onClick={() => !refreshing && onRefresh()}>
        <RefreshIcon busy={refreshing} />
        {refreshing ? "Refreshing" : "Refresh"}
      </Button>
      {tableCount > 0 && (
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onExport} loading={exporting}>
          <Download />
          {exporting ? "Exporting" : "Export SVG"}
        </Button>
      )}
    </div>
  );
}
