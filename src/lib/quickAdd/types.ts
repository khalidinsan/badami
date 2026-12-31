import type { StoredFile } from "@/lib/storedFiles";
import type { ShelfSource } from "@/db/queries/shelf";

/** A part of the first line that means something. `start` and `end` are places in the text. */
export type Token = { start: number; end: number; text: string } & (
  | {
      kind: "date";
      /** YYYY-MM-DD */
      date: string;
      /** HH:mm, or null for a whole day */
      time: string | null;
      /** An RRULE as the task drawer writes it, or null */
      repeat: string | null;
    }
  | { kind: "priority"; priority: "urgent" | "high" | "medium" | "low" }
  /** What follows the @. `projectId` is null until it names one project. */
  | { kind: "project"; query: string; projectId: string | null }
);
export type TokenKind = Token["kind"];

export interface ParsedLine {
  /** At most one of each kind, in the order of the text */
  tokens: Token[];
  /** The line without the parts that were understood, with single spaces */
  title: string;
}

export interface ParseContext {
  projects: { id: string; name: string }[];
  /** For tests. The present moment otherwise. */
  now?: Date;
  /** Texts the user turned back into plain words with the x of a chip */
  ignored?: string[];
}

/** Values picked in a chip. They win over the text. `null` means none. */
export interface Picked {
  date?: { date: string; time: string | null; repeat: string | null } | null;
  priority?: "urgent" | "high" | "medium" | "low" | null;
  projectId?: string | null;
}

export type Destination = "task" | "page" | "shelf";

/** Everything in the Quick add window. Kept while it is hidden. */
export interface Draft {
  line: string;
  ignored: string[];
  picked: Picked;
  /** BlockNote JSON of the note, or null when there is none */
  note: string | null;
  files: StoredFile[];
  /** Null follows the rule: a day, project, or priority makes it a task, else the Shelf */
  destination: Destination | null;
  source: ShelfSource;
  /** ISO time of the last edit */
  editedAt: string | null;
}

/** What a draft means once the line is read */
export interface Meaning {
  title: string;
  date: string | null;
  time: string | null;
  repeat: string | null;
  priority: "urgent" | "high" | "medium" | "low" | null;
  projectId: string | null;
  destination: Destination;
}
