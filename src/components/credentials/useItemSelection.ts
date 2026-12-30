import { useMemo, useRef, useState, type RefObject } from "react";
import { isModKey } from "@/lib/modKey";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";
import type { CredentialViews } from "./CredentialShell";
import { copyFromItem } from "./itemActions";

/** Which items of a list are chosen. `visible` is in the order of the screen. */
export function useItemSelection(visible: CredentialRow[]) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);

  // An action must never touch an item that a filter hides
  const items = useMemo(() => visible.filter((c) => picked.has(c.id)), [visible, picked]);
  const ids = useMemo(() => new Set(items.map((c) => c.id)), [items]);

  /** `range` also takes everything since the last one that was chosen */
  const toggle = (id: string, range = false) => {
    const next = new Set(ids);
    const from = visible.findIndex((c) => c.id === anchor.current);
    const to = visible.findIndex((c) => c.id === id);
    if (range && from >= 0) {
      for (const c of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(c.id);
    } else {
      if (!next.delete(id)) next.add(id);
      anchor.current = id;
    }
    setPicked(next);
  };

  return {
    ids: ids as ReadonlySet<string>,
    items,
    toggle,
    all: () => setPicked(new Set(visible.map((c) => c.id))),
    clear: () => setPicked(new Set()),
  };
}

export type ItemSelection = ReturnType<typeof useItemSelection>;

const typing = (target: HTMLElement) =>
  target.isContentEditable || !!target.closest("input:not([type=checkbox]), textarea, select");

/**
 * The keys of a list of items: arrows move, Enter opens (the row is a button), Space
 * chooses, and Cmd with C, U, or T copies. True when the key was used.
 */
export function handleItemKey(
  e: KeyboardEvent,
  list: RefObject<HTMLElement | null>,
  visible: CredentialRow[],
  views: CredentialViews,
  selection: ItemSelection,
): boolean {
  const target = e.target as HTMLElement;
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
    return false;
  }
  // Rows that are fading out are still there, but no longer in the list
  const rows = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? []).filter((row) =>
    visible.some((c) => c.id === row.dataset.item),
  );
  const focusedId = target.dataset?.item;
  const current = visible.find((c) => c.id === (focusedId ?? views.viewingId));

  if (isModKey(e) && !e.shiftKey && !e.altKey) {
    if (typing(target)) return false;
    const key = e.key.toLowerCase();
    if (key === "a" && list.current?.contains(target)) {
      selection.all();
      return true;
    }
    const what = ({ c: "password", u: "username", t: "code" } as const)[key];
    // Text that the user marked is what they want to copy
    if (!what || !current || (key === "c" && window.getSelection()?.toString())) return false;
    void copyFromItem(current, what);
    return true;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return false;

  if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
    const inSearch = target.matches("input[type=search]");
    if (rows.length === 0 || (typing(target) && !(inSearch && e.key === "ArrowDown"))) return false;
    // Buttons, chips, and sliders have their own use for the arrows
    if (!focusedId && !inSearch && target !== document.body && target.closest("button, a, [role]:not([role=tabpanel])")) {
      return false;
    }
    const at = rows.findIndex((row) => row.dataset.item === (focusedId ?? (inSearch ? undefined : views.viewingId)));
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : at < 0 ? 0 : at + (e.key === "ArrowDown" ? 1 : -1);
    const row = rows[Math.min(Math.max(next, 0), rows.length - 1)];
    row.focus();
    row.scrollIntoView({ block: "nearest" });
    if (e.shiftKey && row.dataset.item) {
      if (focusedId && selection.ids.size === 0) selection.toggle(focusedId);
      else selection.toggle(row.dataset.item, true);
    }
    return true;
  }
  if (!focusedId || !current) return false;
  if (e.key === " ") {
    selection.toggle(focusedId);
    return true;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    if (current.deleted_at) return false;
    const gone = selection.items.length > 0 ? selection.items : [current];
    void useCredentialStore.getState().trashCredentials(gone.map((c) => c.id));
    selection.clear();
    return true;
  }
  return false;
}
