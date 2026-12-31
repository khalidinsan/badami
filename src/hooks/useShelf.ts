import { useCallback, useEffect, useRef, useState } from "react";
import { countShelfItems, getShelfItems, type ShelfItem } from "@/db/queries/shelf";
import { useDataChanged } from "@/lib/dataEvents";

/** What is on the Shelf, newest first, kept up to date with other screens and windows. */
export function useShelf() {
  const [items, setItems] = useState<ShelfItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const newest = useRef(0);

  /** Rejects when it failed. What is on screen stays. */
  const load = useCallback(async () => {
    const run = ++newest.current;
    const loaded = await getShelfItems();
    // An older answer must not win over a newer one
    if (run === newest.current) {
      setItems(loaded);
      setError(null);
    }
    return loaded;
  }, []);

  const refresh = useCallback(() => {
    load().catch((err) => {
      console.error("Couldn't load the Shelf", err);
      setError(err);
    });
  }, [load]);

  useEffect(refresh, [refresh]);
  useDataChanged(["shelf"], refresh);

  return { items, error, load, refresh };
}

/** How many things wait on the Shelf */
export function useShelfCount(): number {
  const [count, setCount] = useState(0);
  const refresh = useCallback(() => {
    countShelfItems().then(setCount, (err) => console.error("Couldn't count the Shelf", err));
  }, []);
  useEffect(refresh, [refresh]);
  useDataChanged(["shelf"], refresh);
  return count;
}
