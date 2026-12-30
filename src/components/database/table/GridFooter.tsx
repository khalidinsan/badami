import { ChevronLeft, ChevronRight, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * Which rows are shown, how long they took, and paging. Free at the right for the
 * AI button. A narrow card keeps the rows and the paging.
 */
export function GridFooter({
  range,
  timing,
  page,
  totalPages,
  hasNextPage,
  pageSize,
  onPage,
  onPageSize,
}: {
  range: string;
  /** Null while loading */
  timing: string | null;
  page: number;
  /** Null when the number of rows isn't known */
  totalPages: number | null;
  hasNextPage: boolean;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  return (
    <div className="@container shrink-0">
      <div className="flex h-12 items-center gap-3 border-t border-border pr-20 pl-5 text-xs whitespace-nowrap text-muted-foreground">
        <span className="shrink-0 tabular-nums">{range}</span>
        <Select value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v))}>
          <SelectTrigger
            size="sm"
            aria-label="Rows per page"
            className="border-transparent bg-transparent text-xs text-ink-2 hover:bg-track dark:bg-transparent @max-md:hidden"
          >
            <span>
              <SelectValue /> per page
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Rows per page</SelectLabel>
              {[50, 100, 500, 1000].map((size) => (
                <SelectItem key={size} value={String(size)} icon={Rows3}>
                  {size.toLocaleString()}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        {timing === null ? (
          <span className="view-state-delayed min-w-0 truncate @max-xl:hidden">Loading rows</span>
        ) : (
          <span className="min-w-0 truncate tabular-nums @max-xl:hidden">{timing}</span>
        )}
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => onPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-8 text-center tabular-nums">
            {page}
            {totalPages !== null && ` of ${totalPages.toLocaleString()}`}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next page"
            disabled={!hasNextPage}
            onClick={() => onPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
