import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";

/** Takes a line out of a form. Undo puts it back at its place. */
export function removeWithUndo<T extends { id: string }>(
  setItems: Dispatch<SetStateAction<T[]>>,
  item: T,
  /** "Column “note” removed" */
  title: string,
) {
  let at = -1;
  setItems((items) => {
    at = items.findIndex((other) => other.id === item.id);
    return items.filter((other) => other.id !== item.id);
  });
  toast(title, {
    action: {
      label: "Undo",
      onClick: () =>
        setItems((items) => {
          if (items.some((other) => other.id === item.id)) return items;
          const place = at < 0 ? items.length : at;
          return [...items.slice(0, place), item, ...items.slice(place)];
        }),
    },
  });
}
