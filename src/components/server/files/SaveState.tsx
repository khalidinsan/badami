import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Check } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const MARK_SHOWN_MS = 2400;

/** Whether a file is saved, in words. A save that worked is marked for a moment. Key it by file. */
export function SaveState({ saving, dirty }: { saving: boolean; dirty: boolean }) {
  const [justSaved, setJustSaved] = useState(false);
  const wasSaving = useRef(saving);

  useEffect(() => {
    const finished = wasSaving.current && !saving && !dirty;
    wasSaving.current = saving;
    if (finished) setJustSaved(true);
    else if (saving || dirty) setJustSaved(false);
  }, [saving, dirty]);

  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), MARK_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);

  return (
    <span
      role="status"
      className={cn(
        "flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap",
        saving ? "text-blue-ink" : dirty ? "text-almond-ink" : justSaved ? "text-success-ink" : "text-muted-foreground",
      )}
    >
      {saving ? (
        <>
          <Spinner className="size-3.5" /> Saving
        </>
      ) : dirty ? (
        <>
          <span className="size-2 rounded-full bg-almond" /> Unsaved changes
        </>
      ) : (
        <>
          {justSaved && (
            <motion.span
              initial={{ scale: 0.3 }}
              animate={{ scale: 1 }}
              transition={{ type: "spring", stiffness: 480, damping: 18 }}
              className="grid size-4 place-items-center rounded-full bg-success text-white"
            >
              <Check className="size-2.5" strokeWidth={3.5} />
            </motion.span>
          )}
          Saved
        </>
      )}
    </span>
  );
}
