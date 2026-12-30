import { useEffect, useState } from "react";

const SHOWN_MS = 1800;

/** For the short "Saved" beside a control. Call `markSaved` once it is stored. */
export function useSaved() {
  const [savedAt, setSavedAt] = useState(0);
  useEffect(() => {
    if (!savedAt) return;
    const timer = setTimeout(() => setSavedAt(0), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [savedAt]);
  return { saved: savedAt > 0, markSaved: () => setSavedAt(Date.now()) };
}
