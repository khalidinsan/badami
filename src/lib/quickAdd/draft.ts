import type { StoredFile } from "@/lib/storedFiles";
import { EMPTY_DRAFT } from "./meaning";
import { isEmptyNote, readNote, textBlock } from "./note";
import type { Destination, Draft } from "./types";

/** Where the draft is kept. Whatever deletes stored files has to look here first. */
export const DRAFT_KEY = "badami_quick_add_draft";

/** An older draft says when it was written */
const OLD_AFTER_MS = 60_000;

const DESTINATIONS: Destination[] = ["task", "page", "shelf"];

export const newDraft = (): Draft => ({ ...EMPTY_DRAFT });

export const isEmptyDraft = (draft: Draft) =>
  !draft.line.trim() &&
  draft.files.length === 0 &&
  isEmptyNote(draft.note) &&
  !Object.values(draft.picked).some((value) => value != null);

/** The draft of last time. Anything unreadable counts as none. */
export function loadDraft(): Draft {
  const empty = newDraft();
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as Partial<Draft> | null;
    if (!saved || typeof saved.line !== "string") return empty;
    return {
      ...empty,
      line: saved.line,
      ignored: Array.isArray(saved.ignored) ? saved.ignored : [],
      picked: saved.picked ?? {},
      note: typeof saved.note === "string" ? saved.note : null,
      files: Array.isArray(saved.files) ? (saved.files as StoredFile[]) : [],
      destination: DESTINATIONS.find((d) => d === saved.destination) ?? null,
      source: saved.source ?? "typed",
      editedAt: saved.editedAt ?? null,
    };
  } catch {
    return empty;
  }
}

export function storeDraft(draft: Draft): void {
  if (isEmptyDraft(draft)) localStorage.removeItem(DRAFT_KEY);
  else localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
}

/** "From 12 minutes ago", or null for a draft that is empty or was edited just now. */
export function draftAge(draft: Draft, now = Date.now()): string | null {
  if (!draft.editedAt || isEmptyDraft(draft)) return null;
  const ms = now - Date.parse(draft.editedAt);
  if (!(ms > OLD_AFTER_MS)) return null;
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const [count, unit] = days ? [days, "day"] : hours ? [hours, "hour"] : [minutes, "minute"];
  return `From ${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** The words that became the title, and what is left for the note. */
export interface PastedText {
  title: string;
  /** Null when all of it fits in the title */
  note: string | null;
}

const LONGEST_TITLE = 100;

/** Text of more than one line becomes a title and a note. A single line stays as it is. */
export function splitPasted(text: string): PastedText {
  const lines = text.replace(/\r\n?/g, "\n").trim().split("\n");
  const first = lines[0].trim();
  if (lines.length === 1) return { title: first, note: null };
  if (first.length <= LONGEST_TITLE) {
    return { title: first, note: textToNote(lines.slice(1)) };
  }
  // The first words name it, and the note keeps the whole text
  const start = first.slice(0, 60);
  return { title: start.slice(0, start.lastIndexOf(" ")) || start, note: textToNote(lines) };
}

function textToNote(lines: string[]): string {
  const from = lines.findIndex((line) => line.trim());
  return JSON.stringify(lines.slice(from).map((line) => textBlock(line.trimEnd())));
}

/** Both notes, one after the other. */
export function joinNotes(first: string | null, second: string): string {
  if (isEmptyNote(first)) return second;
  return JSON.stringify([...readNote(first), ...readNote(second)]);
}
