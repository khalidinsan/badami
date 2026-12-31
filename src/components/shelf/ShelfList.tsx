import type { Ref } from "react";
import { AnimatePresence } from "framer-motion";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { ListRow } from "@/components/ui/motion";
import type { ShelfItem } from "@/db/queries/shelf";
import { cn } from "@/lib/utils";
import { ItemLead } from "./FileParts";
import { useItemMenu, type ItemActions } from "./itemMenu";
import { byDay, describeItem, rowTime } from "./shelfText";

export function ShelfList({
  items,
  openId,
  onOpen,
  actions,
  className,
  ref,
}: {
  items: ShelfItem[];
  openId: string | null;
  onOpen: (id: string) => void;
  actions: ItemActions;
  className?: string;
  ref?: Ref<HTMLElement>;
}) {
  const { menuOf, onCloseAutoFocus } = useItemMenu(actions);
  return (
    <nav
      ref={ref}
      aria-label="Things on the Shelf"
      className={cn("surface-card min-h-0 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-3", className)}
    >
      {byDay(items).map((group) => (
        <section key={group.label} aria-label={group.label} className="not-first:mt-3">
          <h2 className="px-2 pt-1.5 pb-1 text-[11px] leading-4 font-semibold text-muted-foreground">{group.label}</h2>
          <AnimatePresence initial={false}>
            {group.items.map((item) => (
              <ListRow key={item.id}>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      data-shelf-id={item.id}
                      aria-current={item.id === openId || undefined}
                      onClick={() => onOpen(item.id)}
                      className={cn(
                        "group/row flex h-14 w-full items-center gap-3 rounded-xl px-2 text-left outline-none transition-colors active:scale-100 focus-visible:ring-2 focus-visible:ring-ring",
                        item.id === openId ? "bg-blue-soft" : "hover:bg-well",
                      )}
                    >
                      <ItemLead item={item} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] leading-[18px] font-semibold">{item.title}</span>
                        <span className="block truncate text-xs leading-4 text-ink-2">{describeItem(item)}</span>
                      </span>
                      <time dateTime={item.created_at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {rowTime(item.created_at)}
                      </time>
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent menu={() => menuOf(item)} onCloseAutoFocus={onCloseAutoFocus} />
                </ContextMenu>
              </ListRow>
            ))}
          </AnimatePresence>
        </section>
      ))}
    </nav>
  );
}
