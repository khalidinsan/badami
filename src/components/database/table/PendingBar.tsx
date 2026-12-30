import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export type PendingBarState = "pending" | "saving" | "saved" | null;

/**
 * Floats over the bottom of a card while it holds changes that are not saved.
 * Put it in a `relative` card. It sits above the footer, and so above the AI button.
 */
export function PendingBar({
  state,
  label,
  note,
  onReview,
  onUndoAll,
}: {
  /** Null slides it out */
  state: PendingBarState;
  label: string;
  note?: ReactNode;
  onReview: () => void;
  onUndoAll?: () => void;
}) {
  return (
    <div className="pointer-events-none @container absolute inset-x-0 bottom-14 z-40 flex justify-center px-4">
      <AnimatePresence>
        {state && (
          <motion.div
            key="bar"
            role="status"
            initial={{ opacity: 0, y: 28 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 28 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="bg-night elev-pop pointer-events-auto flex h-12 max-w-full items-center gap-3 rounded-full pr-2 pl-5 text-[13px] @max-sm:gap-1.5 text-on-night"
          >
            {state === "saving" ? (
              <Spinner className="text-[#7fb0ff]" />
            ) : state === "saved" ? (
              <motion.span
                initial={{ scale: 0.3 }}
                animate={{ scale: 1 }}
                transition={{ type: "spring", stiffness: 480, damping: 18 }}
                className="grid size-5 shrink-0 place-items-center rounded-full bg-[#3bd39b] text-[#06251a]"
              >
                <Check className="size-3" strokeWidth={3} />
              </motion.span>
            ) : (
              <Pencil className="size-4 shrink-0 @max-sm:hidden" />
            )}
            <span className={state === "pending" ? "min-w-0 truncate font-semibold" : "truncate pr-3 font-semibold"}>
              {label}
            </span>
            {state === "pending" && (
              <>
                {note && <span className="min-w-0 truncate text-xs text-on-night-2 @max-xl:hidden">{note}</span>}
                {onUndoAll && (
                  <button
                    type="button"
                    onClick={onUndoAll}
                    className="shrink-0 rounded-full px-2 py-1 font-medium text-on-night-2 transition-colors hover:text-white"
                  >
                    Undo all
                  </button>
                )}
                <Button size="sm" onClick={onReview} className="shrink-0">
                  Review<span className="-ml-0.5 @max-sm:hidden">and save</span>
                </Button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
