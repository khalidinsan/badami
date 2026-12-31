import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from "@blocknote/core";
import type { Block } from "@blocknote/core";
import { FileMention } from "./FileMention";
import { VideoEmbed } from "./VideoEmbed";

/** Shared by every editor: BlockNote throws on blocks that its schema doesn't know. */
export const editorSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    videoEmbed: VideoEmbed(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    fileMention: FileMention,
  },
});

export type NotesEditor = typeof editorSchema.BlockNoteEditor;

/** Read saved notes. Text that isn't a BlockNote document becomes paragraphs. */
export function parseEditorContent(content: string | null | undefined): Block[] | undefined {
  if (!content) return undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    if (Array.isArray(parsed)) return parsed.length > 0 ? (parsed as Block[]) : undefined;
  } catch {
    // Plain text
  }
  return content
    .split("\n")
    .filter(Boolean)
    .map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text, styles: {} }],
    })) as unknown as Block[];
}
