import { useEffect, useState } from "react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { useTabActive } from "@/components/layout/TabActive";
import { AppTile } from "@/components/ui/app-tile";
import { useDataChanged } from "@/lib/dataEvents";
import { openTarget } from "@/lib/openTarget";
import { loadRecentItems, type RecentItem } from "./recentItems";

dayjs.extend(relativeTime);

/** Left out while there is nothing to go back to. */
export function RecentSection() {
  const { isActive } = useTabActive();
  const [items, setItems] = useState<RecentItem[]>([]);

  const load = () => void loadRecentItems().then(setItems);
  useEffect(() => {
    if (isActive) load();
  }, [isActive]);
  useDataChanged(["pages", "projects", "api", "servers", "connections"], () => {
    if (isActive) load();
  });

  if (items.length === 0) return null;
  return (
    <section aria-labelledby="home-recent" className="animate-[view-state-in_160ms_ease-out]">
      <h2 id="home-recent" className="mb-3 font-display text-[17px] font-semibold">
        Pick up where you left off
      </h2>
      <div className="grid grid-cols-2 gap-4 @4xl:grid-cols-4">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => openTarget(item.route)}
            className="surface-card min-w-0 p-4 text-left transition-transform duration-150 outline-none hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.98]"
          >
            <span className="flex items-start justify-between gap-2">
              <AppTile name={item.tile} className="size-9" />
              <span className="truncate text-xs text-muted-foreground">{dayjs(item.at).fromNow()}</span>
            </span>
            <span className="mt-3 block truncate text-sm font-semibold">{item.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{item.detail}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
