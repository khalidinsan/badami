import { useCallback, useEffect, useMemo, useState } from "react";
import { Bookmark, Code2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getSavedQueries } from "@/db/queries/dbClient";
import { useDataChanged } from "@/lib/dataEvents";
import type { DbConnectionRow, DbSavedQueryRow } from "@/types/db";

const SHOWN = 5;

/** Saved queries of these connections, newest first. Shows nothing when there are none. */
export function SavedQueriesCard({
  connections,
  onOpen,
}: {
  connections: DbConnectionRow[];
  /** Open the query in a new tab of its connection */
  onOpen: (connection: DbConnectionRow, sql: string) => void;
}) {
  const [queries, setQueries] = useState<DbSavedQueryRow[]>([]);
  const [showAll, setShowAll] = useState(false);
  const byId = useMemo(() => new Map(connections.map((c) => [c.id, c])), [connections]);
  // Connecting changes a connection, but not which ones there are
  const ids = connections.map((c) => c.id).join();

  const load = useCallback(() => {
    if (!ids) return setQueries([]);
    Promise.all(ids.split(",").map((id) => getSavedQueries(id)))
      .then((lists) => {
        const own = lists.flat().filter((q) => q.connection_id !== null);
        setQueries(own.sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
      })
      // The panel in the workspace reports it. Here it is only a shortcut.
      .catch(console.error);
  }, [ids]);
  useEffect(load, [load]);
  useDataChanged(["connections"], load);

  const rows = queries.filter((q) => byId.has(q.connection_id!));
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="saved-queries">
      <h2 id="saved-queries" className="mb-3 font-display text-[17px] font-semibold">
        Saved queries
      </h2>
      <div className="surface-card max-w-3xl p-2">
        {(showAll ? rows : rows.slice(0, SHOWN)).map((query) => {
          const connection = byId.get(query.connection_id!)!;
          return (
            <div key={query.id} className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-well">
              <Bookmark className="size-4 shrink-0 fill-almond text-almond" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={query.description ?? undefined}>
                  {query.name}
                </p>
                <p className="truncate text-xs text-muted-foreground">{connection.name}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpen(connection, query.sql_content)}
                aria-label={`Open ${query.name}`}
              >
                <Code2 />
                Open
              </Button>
            </div>
          );
        })}
        {rows.length > SHOWN && (
          <button
            className="px-3 py-2 text-[13px] font-semibold text-blue-ink"
            onClick={() => setShowAll((all) => !all)}
          >
            {showAll ? "Show fewer" : `Show all ${rows.length}`}
          </button>
        )}
      </div>
    </section>
  );
}
