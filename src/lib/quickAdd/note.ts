export interface NoteInline {
  type: string;
  text?: string;
  styles?: Record<string, unknown>;
  href?: string;
  props?: Record<string, unknown>;
  content?: NoteInline[] | string;
}

interface NoteTable {
  rows: { cells: (NoteInline[] | { content: NoteInline[] })[] }[];
}

/** A block of a note, as BlockNote saves it. Ones made here can leave out what is the default. */
export interface NoteBlock {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: NoteInline[] | string | NoteTable;
  children?: NoteBlock[];
}

export const textBlock = (text: string): NoteBlock => ({
  type: "paragraph",
  content: text ? [{ type: "text", text, styles: {} }] : [],
});

/** The blocks of a saved note. Plain text becomes paragraphs. */
export function readNote(note: string | null): NoteBlock[] {
  if (!note) return [];
  try {
    const blocks: unknown = JSON.parse(note);
    if (Array.isArray(blocks) && blocks.every((b) => typeof b?.type === "string")) return blocks;
  } catch {
    // Not JSON
  }
  return note.split("\n").filter(Boolean).map(textBlock);
}

/** The text of inline content, with the names of files */
export function inlineText(content: NoteBlock["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => item.text ?? (item.type === "fileMention" ? String(item.props?.name) : inlineText(item.content)))
    .join("");
}

/** An empty line */
export const isBlankBlock = (block: NoteBlock): boolean =>
  block.type === "paragraph" &&
  !inlineText(block.content).trim() &&
  (block.children ?? []).every(isBlankBlock);

export const isEmptyNote = (note: string | null): boolean => readNote(note).every(isBlankBlock);

function linesOf({ content, props, children = [] }: NoteBlock): string[] {
  const own =
    content && typeof content === "object" && "rows" in content
      ? content.rows.map(({ cells }) =>
          cells.map((cell) => inlineText(Array.isArray(cell) ? cell : cell.content)).join(" "),
        )
      : [inlineText(content) || String(props?.name ?? "")];
  return [...own, ...children.flatMap(linesOf)];
}

/** Plain text, one line for each block that has any */
export const noteText = (note: string | null): string =>
  readNote(note)
    .flatMap(linesOf)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
// A picture has the address `badami-file:<id>`. Another file is mentioned with its path, `.../files/<id>/<name>`,
// where JSON writes a backslash of Windows as two.
const FILE_ID = new RegExp(`(?:badami-file:|[\\\\/]files[\\\\/]+)(${UUID})`, "gi");

/** The stored files that a saved text shows or mentions */
export const fileIdsIn = (text: string | null): string[] => [
  ...new Set([...(text ?? "").matchAll(FILE_ID)].map((match) => match[1])),
];
