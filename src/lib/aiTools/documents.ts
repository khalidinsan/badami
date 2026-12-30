import { v4 as uuidv4 } from "uuid";

interface Inline {
  type: string;
  text?: string;
  styles?: Record<string, unknown>;
  href?: string;
  content?: Inline[] | string;
  props?: Record<string, any>;
}

interface Block {
  id?: string;
  type: string;
  props?: Record<string, any>;
  content?: unknown;
  children?: Block[];
}

const LIST_ITEMS = ["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"];
const EMBEDS = ["image", "video", "videoEmbed"];
const ATTACHMENTS = ["file", "audio"];

const childrenOf = (block: Block): Block[] => (Array.isArray(block.children) ? block.children : []);

/** The blocks the editor would show for saved content. */
async function readBlocks(content: string | null): Promise<Block[]> {
  const { parseEditorContent } = await import("@/components/editor/schema");
  const blocks = (parseEditorContent(content) ?? []) as unknown as Block[];
  if (blocks.every((block) => typeof block?.type === "string")) return blocks;
  return [{ type: "paragraph", content: [{ type: "text", text: content!, styles: {} }] }];
}

// ── Blocks to Markdown ──────────────────────────────────────────────

const isWord = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);

/** Escape only what would read as formatting, so the text stays easy to quote. */
function escapeText(text: string): string {
  return text.replace(/[\\`*_~[<&]/g, (char, i: number) => {
    const rest = text.slice(i, i + 200);
    const next = text[i + 1];
    switch (char) {
      case "\\":
        return !next || /[!-/:-@[-`{-~\n]/.test(next) ? "\\\\" : char;
      case "*":
        return text[i - 1] === " " && next === " " ? char : "\\*";
      case "_":
        return isWord(text[i - 1]) && isWord(next) ? char : "\\_";
      case "~":
        return text.indexOf("~") === text.lastIndexOf("~") ? char : "\\~";
      case "[":
        return /^\[[^\]]*\][(:]/.test(rest) ? "\\[" : char;
      case "<":
        return /^<(br ?\/?>|https?:|mailto:)/i.test(rest) ? "&lt;" : char;
      case "&":
        return /^&#?\w+;/.test(rest) ? "&amp;" : char;
      default:
        return `\\${char}`;
    }
  });
}

/** Text of a block that would otherwise start a list, a heading, or another block. */
function escapeLines(text: string): string {
  return text
    .trim()
    .replace(/^[ \t]+/gm, "")
    .replace(/^(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|-{3,}|=+\s*$|\|(?=\s*:?-)|:(?=-))/gm, "\\$1")
    .replace(/^(\d+)([.)])(?=\s|$)/gm, "$1\\$2")
    .replace(/\n(?=\n)/g, "\n\\");
}

const fenceFor = (code: string, shortest: number) =>
  "`".repeat(Math.max(shortest, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)));

function codeSpan(code: string): string {
  const fence = fenceFor(code, 1);
  const pad = /^`|`$|^ .* $/.test(code) ? " " : "";
  return `${fence}${pad}${code}${pad}${fence}`;
}

const linkTo = (label: string, url: string) =>
  `[${label}](${/[\s()]/.test(url) ? `<${url}>` : url})`;

const escapeLabel = (label: string) => label.replace(/\s+/g, " ").replace(/[[\]\\]/g, "\\$&");

const MARKS = [
  ["bold", "**"],
  ["italic", "*"],
  ["strike", "~~"],
] as const;

function inlineMarkdown(content: unknown, marks: readonly (typeof MARKS)[number][] = MARKS): string {
  if (typeof content === "string") return escapeText(content);
  if (!Array.isArray(content)) return "";
  if (marks.length === 0) return (content as Inline[]).map(leafMarkdown).join("");

  const [[style, mark], ...rest] = marks;
  const has = (item: Inline) => !!item?.styles?.[style];
  let out = "";
  for (let i = 0; i < content.length; ) {
    const from = i;
    while (i < content.length && has(content[i]) === has(content[from])) i++;
    const inner = inlineMarkdown(content.slice(from, i), rest);
    // Markdown has no bold spaces.
    out += has(content[from])
      ? inner.replace(/^(\s*)([^]*?)(\s*)$/, (_, before, text, after) =>
          text ? `${before}${mark}${text}${mark}${after}` : before + after,
        )
      : inner;
  }
  return out;
}

function leafMarkdown(item: Inline): string {
  if (!item) return "";
  if (item.type === "text") {
    const text = String(item.text ?? "");
    return item.styles?.code && text ? codeSpan(text) : escapeText(text);
  }
  if (item.type === "fileMention") {
    const { name, path, kind } = item.props ?? {};
    const scheme = kind === "folder" ? "badami-folder" : "badami-file";
    return linkTo(escapeLabel(name || path || kind), `${scheme}:${encodeURIComponent(path ?? "")}`);
  }
  const inner = inlineMarkdown(item.content);
  if (item.type !== "link" || !item.href) return inner;
  const plain = Array.isArray(item.content) ? item.content.map((c) => c.text).join("") : item.content;
  return plain === item.href && /^https?:\/\/[^\s<>]+$/.test(plain)
    ? `<${item.href}>`
    : linkTo(inner, item.href);
}

interface TableCell {
  content?: unknown;
  props?: { colspan?: number };
}

function tableMarkdown(content: any): string {
  const rows: string[][] = (content?.rows ?? []).map((row: { cells?: unknown[] }) =>
    (row.cells ?? []).flatMap((cell) => {
      const { content: inline, props } =
        cell && typeof cell === "object" && !Array.isArray(cell)
          ? (cell as TableCell)
          : ({ content: cell } as TableCell);
      const text = inlineMarkdown(inline).trim().replace(/\|/g, "\\|").replace(/\n/g, "<br>");
      return [text, ...Array<string>(Math.max(0, (props?.colspan ?? 1) - 1)).fill("")];
    }),
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (width === 0) return "";
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  return [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
}

/**
 * How Markdown refers to an image or file. Pasted ones hold megabytes of data,
 * so those are named by their block.
 */
function mediaUrl(block: Block): string {
  const url = String(block.props?.url ?? "");
  return /^https?:\/\/[^\s<>"`{}|^\\]+$/.test(url) ? url : `embedded:${block.id ?? "unknown"}`;
}

/** One block without its children. */
function blockMarkdown(block: Block, number: number): string {
  const { type, props = {}, content } = block;
  if (type === "codeBlock") {
    const code = Array.isArray(content)
      ? content.map((item: Inline) => item?.text ?? "").join("")
      : String(content ?? "");
    const fence = fenceFor(code, 3);
    const language = props.language && props.language !== "text" ? props.language : "";
    return `${fence}${language}\n${code}\n${fence}`;
  }
  if (type === "table") return tableMarkdown(content);
  if (type === "divider") return "---";
  if (EMBEDS.includes(type) || ATTACHMENTS.includes(type)) {
    const label = escapeLabel(String(props.caption || props.name || (type === "videoEmbed" ? "video" : type)));
    return `${EMBEDS.includes(type) ? "!" : ""}${linkTo(label, mediaUrl(block))}`;
  }

  const text = inlineMarkdown(content);
  if (type === "heading") {
    const level = Math.min(6, Math.max(1, Number(props.level) || 1));
    return `${"#".repeat(level)} ${text.trim().replace(/\s*\n\s*/g, " ").replace(/ (#+)$/, " \\$1")}`;
  }
  const lines = escapeLines(text);
  if (type === "quote") return `> ${lines.replace(/\n/g, "\n> ")}`;
  if (LIST_ITEMS.includes(type)) {
    const marker = type === "numberedListItem" ? `${number}. ` : "- ";
    const box = type === "checkListItem" ? (props.checked ? "[x] " : "[ ] ") : "";
    // Without the backslash, a list item joins its lines.
    const item = lines.replace(/\n\\(?=\n)/g, "\n").replace(/\n/g, "\\\n");
    return `${marker}${box}${item.replace(/\n/g, `\n${" ".repeat(marker.length)}`)}`;
  }
  return lines;
}

/** Where a block's own text is in the Markdown */
interface Span {
  /** Index in the document, then in each parent's children */
  path: number[];
  start: number;
  end: number;
  indent: string;
}

function render(blocks: Block[]) {
  let markdown = "";
  let last = "";
  const spans: Span[] = [];

  const walk = (siblings: Block[], parent: number[], indent: string) => {
    let number = 0;
    siblings.forEach((block, i) => {
      const { type, props } = block;
      number = type !== "numberedListItem" ? 0 : number ? number + 1 : (props?.start ?? 1);
      const own = blockMarkdown(block, number);
      const path = [...parent, i];
      if (own) {
        const tight = LIST_ITEMS.includes(type) && LIST_ITEMS.includes(last);
        if (markdown) markdown += tight ? "\n" : "\n\n";
        markdown += indent;
        const start = markdown.length;
        markdown += own.replace(/\n(?!\n|$)/g, `\n${indent}`);
        spans.push({ path, start, end: markdown.length, indent });
        last = type;
      }
      const marker = type === "numberedListItem" ? `${number}. `.length : 2;
      walk(childrenOf(block), path, LIST_ITEMS.includes(type) ? indent + " ".repeat(marker) : indent);
    });
  };
  walk(blocks, [], "");
  return { markdown, spans };
}

// ── Markdown to blocks ──────────────────────────────────────────────

const loadParser = async () => {
  const [{ BlockNoteEditor }, { editorSchema }] = await Promise.all([
    import("@blocknote/core"),
    import("@/components/editor/schema"),
  ]);
  return BlockNoteEditor.create({ schema: editorSchema });
};
let parser: ReturnType<typeof loadParser> | undefined;

// BlockNote drops HTML together with the text in it. These characters never
// occur in text, and stand for "<" and for line breaks while it parses.
const LESS_THAN = "\uFDD0";
const BREAKS: Record<string, string> = { "\uFDD1": "<br>", "\uFDD2": "<br/>", "\uFDD3": "<br />" };

function hideHtml(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, "\n");
  // The line separator ends a link in front of it, as "<" would.
  for (const [char, tag] of Object.entries(BREAKS)) text = text.split(tag).join(`\u2028${char}`);
  return text.replace(/(\]\()?<(?!https?:|mailto:)/g, (match, link) => (link ? match : LESS_THAN));
}

function restoreHtml(text: string, isCode: boolean): string {
  const restored = text
    .replace(/\u2028([\uFDD1-\uFDD3])/g, (_, char) => (isCode ? BREAKS[char] : "\n"))
    .replace(/\uFDD0/g, "<");
  // A hard line break comes out as two.
  return isCode ? restored : restored.replace(/\n\n/g, "\n");
}

function readInline(content: Inline[]): Inline[] {
  return content.map((item) => {
    if (item.type === "text") {
      return { ...item, text: restoreHtml(item.text ?? "", !!item.styles?.code) };
    }
    if (item.type !== "link") return item;
    const inner = readInline(item.content as Inline[]);
    const href = item.href!.replace(/%EF%B7%90/g, "%3C");
    if (href.startsWith("embedded:")) throw unknownEmbed(href);
    const file = /^badami-(file|folder):(.*)$/.exec(href);
    if (!file) return { ...item, href, content: inner };
    const name = inner.map((c) => c.text).join("");
    return { type: "fileMention", props: { name, path: decodeURIComponent(file[2]), kind: file[1] } };
  });
}

const unknownEmbed = (url: string) =>
  new Error(
    `"${url}" is not in this text. Links that start with "embedded:" only work where they were read, each on its own line.`,
  );

/**
 * `replacing` has the images and files that the Markdown may refer to. New ones
 * from elsewhere become links.
 */
async function parseMarkdown(markdown: string, replacing: Block[] = []): Promise<Block[]> {
  if (!markdown.trim()) return [];

  const media = new Map<string, Block>();
  const collect = (blocks: Block[]) => {
    for (const block of blocks) {
      if (EMBEDS.includes(block.type) || ATTACHMENTS.includes(block.type)) {
        media.set(mediaUrl(block), block);
      }
      collect(childrenOf(block));
    }
  };
  collect(replacing);
  const reused = new Set<Block>();
  const reuse = (original: Block, children: Block[]): Block => {
    const id = original.id && !reused.has(original) ? original.id : uuidv4();
    reused.add(original);
    return { ...original, id, children };
  };

  const read = (block: Block): Block => {
    const children = childrenOf(block).map(read);
    const url = block.props?.url as string | undefined;
    if (url !== undefined) {
      const original = media.get(url);
      if (original) return reuse(original, children);
      if (url.startsWith("embedded:")) throw unknownEmbed(url);
      if (/^data:image\//i.test(url)) return { ...block, children };
      // The editor would load it at once, and the address can carry anything the model has read.
      const label = { type: "text", text: restoreHtml(block.props!.name || url, false), styles: {} };
      return {
        id: block.id,
        type: "paragraph",
        props: {},
        content: [{ type: "link", href: url, content: [label] }],
        children,
      };
    }
    if (block.type === "table") {
      const table = block.content as { rows: { cells: { content: Inline[] }[] }[] };
      const rows = table.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell) => ({ ...cell, content: readInline(cell.content) })),
      }));
      return { ...block, content: { ...table, rows }, children };
    }
    if (!Array.isArray(block.content)) return { ...block, children };
    if (block.type === "codeBlock") {
      const code = (block.content as Inline[]).map((item) => ({
        ...item,
        text: restoreHtml(item.text ?? "", true),
      }));
      return { ...block, content: code, children };
    }

    const items = block.content as Inline[];
    const attachment = items.length === 1 && media.get(items[0].href ?? "");
    if (attachment && ATTACHMENTS.includes(attachment.type)) return reuse(attachment, children);

    const content = readInline(items);
    const first = content[0];
    if (block.type === "bulletListItem" && content.length === 1 && /^\[[ xX]\]$/.test(first.text ?? "")) {
      const checked = first.text !== "[ ]";
      return { ...block, type: "checkListItem", props: { ...block.props, checked }, content: [], children };
    }
    if (block.type === "checkListItem" && first?.text) first.text = first.text.trimStart();
    const end = content[content.length - 1];
    if (block.type === "quote" && end?.text) end.text = end.text.trimEnd();
    return { ...block, content: content.filter((item) => item.text !== ""), children };
  };

  const editor = await (parser ??= loadParser());
  return (editor.tryParseMarkdownToBlocks(hideHtml(markdown)) as unknown as Block[]).map(read);
}

// ── Editing ─────────────────────────────────────────────────────────

/** Keep what Markdown can't express, such as colors, when a block was only rewritten. */
function keepFormatting(old: Block, block: Block): Block {
  const type = old.type === "toggleListItem" && block.type === "bulletListItem" ? old.type : block.type;
  if (type !== old.type) return block;
  const props = { ...old.props };
  for (const key of ["level", "checked", "language", "url", "name"]) {
    if (block.props?.[key] !== undefined) props[key] = block.props[key];
  }
  let content = block.content;
  if (type === "table") {
    const before = old.content as { columnWidths?: unknown[]; headerRows?: number };
    const after = content as { columnWidths: unknown[] };
    content = {
      ...after,
      headerRows: before.headerRows,
      ...(before.columnWidths?.length === after.columnWidths.length && {
        columnWidths: before.columnWidths,
      }),
    };
  }
  return { ...block, id: old.id ?? block.id, type, props, content, children: keepAll(childrenOf(old), childrenOf(block)) };
}

const keepAll = (old: Block[], blocks: Block[]) =>
  old.length === blocks.length ? blocks.map((block, i) => keepFormatting(old[i], block)) : blocks;

/** Every piece of text in a block's content, so it can be changed in place. */
function textItems(content: unknown): Inline[] {
  if (Array.isArray(content)) {
    return (content as Inline[]).flatMap((item) => (item?.type === "text" ? [item] : textItems(item?.content)));
  }
  const rows = (content as { rows?: { cells?: any[] }[] } | undefined)?.rows ?? [];
  return rows.flatMap((row) => (row.cells ?? []).flatMap((cell) => textItems(cell?.content ?? cell)));
}

const MARKUP = /[\\`*_~[\]<>|#&\n]|^\s*([-+]|\d+[.)])(\s|$)|https?:|www\./;

/** Change plain text without touching any formatting. False when the edit needs Markdown. */
function replaceInText(block: Block, find: string, replacement: string): boolean {
  if (block.type !== "codeBlock" && MARKUP.test(replacement)) return false;
  const matches = textItems(block.content).filter((item) => item.text?.includes(find));
  if (matches.length !== 1) return false;
  const [item] = matches;
  const text = item.text!;
  const at = text.indexOf(find);
  const changed = text.slice(0, at) + replacement + text.slice(at + find.length);
  if (!changed.trim() || at !== text.lastIndexOf(find)) return false;
  item.text = changed;
  return true;
}

/**
 * Replace a passage of the document's Markdown that occurs exactly once. Only
 * the blocks it touches are rewritten.
 */
export async function replacePassage(
  content: string | null,
  find: string,
  replacement: string,
): Promise<string> {
  const blocks = await readBlocks(content);
  const { markdown, spans } = render(blocks);
  if (!find.trim()) throw new Error("The passage to replace is empty.");
  const at = markdown.indexOf(find);
  if (at === -1) {
    throw new Error("The passage was not found. Read the text again and copy the passage exactly.");
  }
  if (markdown.indexOf(find, at + 1) !== -1) {
    throw new Error("The passage occurs more than once. Include more of the text around it.");
  }
  const end = at + find.length;
  const touched = spans.filter((span) => span.start < end && span.end > at);
  if (touched.length === 0) throw new Error("The passage has no text in it.");

  const first = touched[0];
  // The deepest level at which one row of siblings holds the whole passage
  let depth = 0;
  const shortest = Math.min(...touched.map((span) => span.path.length));
  while (depth < shortest - 1 && touched.every((s) => s.path[depth] === first.path[depth])) depth++;
  const siblings = first.path
    .slice(0, depth)
    .reduce((level, index) => childrenOf(level[index]), blocks);
  const from = first.path[depth];
  const to = touched[touched.length - 1].path[depth];

  const alone = touched.length === 1;
  const old = siblings[from];
  if (alone && replaceInText(old, find, replacement)) return JSON.stringify(blocks);

  const inside = alone
    ? touched
    : spans.filter(
        ({ path }) =>
          path[depth] >= from &&
          path[depth] <= to &&
          first.path.slice(0, depth).every((index, i) => path[i] === index),
      );
  const start = Math.min(at, inside[0].start);
  const stop = Math.max(end, inside[inside.length - 1].end);
  const text = markdown.slice(start, at) + replacement + markdown.slice(end, stop);
  const { indent } = inside[0];
  let parts = await parseMarkdown(
    indent ? text.replace(new RegExp(`^ {1,${indent.length}}`, "gm"), "") : text,
    siblings.slice(from, to + 1),
  );
  if (alone) {
    const children = childrenOf(old);
    if (parts.length === 0) {
      parts = children;
    } else {
      parts[0] = keepFormatting({ ...old, children: [] }, parts[0]);
      const tail = parts[parts.length - 1];
      tail.children = [...childrenOf(tail), ...children];
    }
  } else {
    parts = keepAll(siblings.slice(from, to + 1), parts);
  }
  siblings.splice(from, to - from + 1, ...parts);
  return JSON.stringify(blocks);
}

/** Text of a saved rich text document (a page, a project overview, or task notes) as Markdown. */
export async function documentToMarkdown(content: string | null): Promise<string> {
  return render(await readBlocks(content)).markdown;
}

/**
 * Markdown as a document in the format the editor saves. Pass the content it
 * replaces to keep the images, videos, and files that the Markdown still has.
 */
export async function markdownToDocument(
  markdown: string,
  replacing: string | null = null,
): Promise<string> {
  return JSON.stringify(await parseMarkdown(markdown, await readBlocks(replacing)));
}

/** Add Markdown to the end of a document. Existing blocks stay exactly as they are. */
export async function appendMarkdown(content: string | null, markdown: string): Promise<string> {
  const added = JSON.stringify(await parseMarkdown(markdown));
  const blocks = await readBlocks(content);
  if (blocks.length === 0) return added;
  if (added === "[]") return content!;
  return `${JSON.stringify(blocks).slice(0, -1)},${added.slice(1)}`;
}
