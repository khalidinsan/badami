import { useId } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { CircleX, Link, SquareX, X } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { MenuDef } from "@/components/ui/menu";
import { EASE_OUT, GLIDE } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { withMod } from "./shortcuts";

export interface OpenFileTab {
  id: string;
  name: string;
  path: string;
  dirty: boolean;
  /** The next file takes its place, unless it is kept */
  preview?: boolean;
}

/** The files that are open in an editor. */
export function FileTabs({
  tabs,
  activeId,
  onActivate,
  onKeep,
  onClose,
  onCopyPath,
}: {
  tabs: OpenFileTab[];
  activeId: string | null;
  onActivate: (id: string) => void;
  /** Double click on a preview */
  onKeep?: (id: string) => void;
  onClose: (ids: string[]) => void;
  onCopyPath: (path: string) => void;
}) {
  const pillId = useId();
  const menu = (tab: OpenFileTab) => (): MenuDef => ({
    groups: [
      {
        items: [
          // The key closes the file on screen, so it only stands there
          { label: "Close", icon: X, keys: tab.id === activeId ? withMod("W") : undefined, onSelect: () => onClose([tab.id]) },
          {
            label: "Close others",
            icon: SquareX,
            disabled: tabs.length === 1,
            onSelect: () => onClose(tabs.filter((t) => t.id !== tab.id).map((t) => t.id)),
          },
          { label: "Close all", icon: CircleX, onSelect: () => onClose(tabs.map((t) => t.id)) },
        ],
      },
      { items: [{ label: "Copy path", icon: Link, onSelect: () => onCopyPath(tab.path) }] },
    ],
  });

  return (
    <div className="relative flex shrink-0 items-center gap-1 overflow-x-auto px-1.5 pb-2">
      <AnimatePresence initial={false} mode="popLayout">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <motion.div
              key={tab.id}
              layout="position"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              transition={{ duration: 0.26, ease: EASE_OUT }}
              className="shrink-0"
            >
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div
                    className={cn(
                      "relative flex h-8 items-center rounded-xl pr-1.5 text-[13px] transition-colors",
                      active ? "font-semibold text-blue-ink" : "text-ink-2 hover:bg-well hover:text-foreground",
                    )}
                  >
                    {active && (
                      <motion.span
                        aria-hidden
                        layoutId={pillId}
                        layoutDependency={activeId}
                        transition={GLIDE}
                        className="absolute inset-0 rounded-xl bg-blue-soft"
                      />
                    )}
                    <Tip label={tab.path} side="bottom">
                      <button
                        className={cn(
                          "relative flex h-full items-center gap-1.5 rounded-xl pr-1 pl-3 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          tab.preview && "italic",
                        )}
                        aria-pressed={active}
                        onClick={() => onActivate(tab.id)}
                        onDoubleClick={() => onKeep?.(tab.id)}
                      >
                        {tab.dirty && (
                          <span role="img" className="motion-mark size-2 shrink-0 rounded-full bg-almond" aria-label="Not saved" />
                        )}
                        <span className="max-w-[180px] truncate">{tab.name}</span>
                      </button>
                    </Tip>
                    <button
                      className="relative grid size-5 shrink-0 place-items-center rounded-full opacity-60 transition-opacity hover:bg-track hover:opacity-100 focus-visible:opacity-100"
                      aria-label={`Close ${tab.name}`}
                      onClick={() => onClose([tab.id])}
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent menu={menu(tab)} />
              </ContextMenu>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
