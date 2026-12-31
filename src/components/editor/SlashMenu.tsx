import { useEffect, useRef, useState, type JSX } from "react";
import { filterSuggestionItems } from "@blocknote/core";
import { SuggestionMenu } from "@blocknote/core/extensions";
import {
  getDefaultReactEmojiPickerItems,
  getDefaultReactSlashMenuItems,
  GridSuggestionMenuController,
  SuggestionMenuController,
  useBlockNoteEditor,
  useExtensionState,
  type DefaultReactGridSuggestionItem,
  type GridSuggestionMenuProps,
  type SuggestionMenuProps,
} from "@blocknote/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  CircleChevronRight,
  Code,
  File,
  FileVideo,
  Folder,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  MonitorPlay,
  Paperclip,
  Pilcrow,
  Quote,
  Search,
  SeparatorHorizontal,
  Smile,
  Table2,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { popupLabel, popupRow, placeHighlight, RowContent, RowRegion } from "@/components/ui/menu";
import { toastError } from "@/lib/errors";
import { getFileName } from "@/lib/fileSystem";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { FloatingBox } from "./FloatingBox";
import { withSystemDialog } from "./systemDialog";

interface Entry {
  group: string;
  title: string;
  icon: LucideIcon;
}

/** Our names, icons, and order. The actions and shortcuts are the ones of BlockNote. */
const ENTRIES: Record<string, Entry> = {
  paragraph: { group: "Text", title: "Text", icon: Pilcrow },
  heading: { group: "Text", title: "Heading 1", icon: Heading1 },
  heading_2: { group: "Text", title: "Heading 2", icon: Heading2 },
  heading_3: { group: "Text", title: "Heading 3", icon: Heading3 },
  bullet_list: { group: "Lists", title: "Bulleted list", icon: List },
  numbered_list: { group: "Lists", title: "Numbered list", icon: ListOrdered },
  check_list: { group: "Lists", title: "To-do list", icon: ListChecks },
  toggle_list: { group: "Lists", title: "Toggle list", icon: CircleChevronRight },
  quote: { group: "Blocks", title: "Quote", icon: Quote },
  code_block: { group: "Blocks", title: "Code", icon: Code },
  table: { group: "Blocks", title: "Table", icon: Table2 },
  divider: { group: "Blocks", title: "Divider", icon: Minus },
  page_break: { group: "Blocks", title: "Page break", icon: SeparatorHorizontal },
  image: { group: "Media", title: "Image", icon: Image },
  video_link: { group: "Media", title: "Video from a link", icon: MonitorPlay },
  video: { group: "Media", title: "Video file", icon: FileVideo },
  audio: { group: "Media", title: "Audio", icon: Volume2 },
  file: { group: "Media", title: "File", icon: Paperclip },
  file_link: { group: "Mention", title: "File on this computer", icon: File },
  folder_link: { group: "Mention", title: "Folder on this computer", icon: Folder },
  emoji: { group: "Mention", title: "Emoji", icon: Smile },
  heading_4: { group: "More headings", title: "Heading 4", icon: Heading4 },
  heading_5: { group: "More headings", title: "Heading 5", icon: Heading5 },
  heading_6: { group: "More headings", title: "Heading 6", icon: Heading6 },
  toggle_heading: { group: "More headings", title: "Toggle heading 1", icon: CircleChevronRight },
  toggle_heading_2: { group: "More headings", title: "Toggle heading 2", icon: CircleChevronRight },
  toggle_heading_3: { group: "More headings", title: "Toggle heading 3", icon: CircleChevronRight },
};
const ORDER = Object.keys(ENTRIES);

interface SlashItem {
  key: string;
  title: string;
  group: string;
  icon: JSX.Element;
  keys?: string[];
  aliases: string[];
  onItemClick: () => void;
}

/** "⌘-ALT-1" as single keys */
const splitBadge = (badge: string) =>
  badge
    .split(/[-+]/)
    .filter(Boolean)
    .map((key) => (isMacOS() ? ({ ALT: "⌥", SHIFT: "⇧" }[key.toUpperCase()] ?? key.toUpperCase()) : key));

async function insertMention(editor: any, kind: "file" | "folder") {
  try {
    const path = await withSystemDialog(() => openDialog({ multiple: false, directory: kind === "folder" }));
    if (typeof path !== "string") return;
    const name = await getFileName(path);
    editor.insertInlineContent([{ type: "fileMention", props: { name, path, kind } }, " "]);
  } catch (err) {
    toastError(`Couldn't add the ${kind}`, err);
  }
}

function slashItems(editor: any): SlashItem[] {
  // `key` is there, only its type leaves it out
  const defaults = getDefaultReactSlashMenuItems(editor) as unknown as {
    key: string;
    title: string;
    badge?: string;
    aliases?: string[];
    onItemClick: () => void;
  }[];
  const own = [
    {
      key: "video_link",
      title: "Video embed",
      aliases: ["video", "embed", "youtube", "vimeo", "dailymotion"],
      onItemClick: () =>
        void editor.insertBlocks([{ type: "videoEmbed" }], editor.getTextCursorPosition().block, "after"),
    },
    {
      key: "file_link",
      title: "File link",
      aliases: ["file", "attachment", "link"],
      onItemClick: () => void insertMention(editor, "file"),
    },
    {
      key: "folder_link",
      title: "Folder link",
      aliases: ["folder", "directory", "link"],
      onItemClick: () => void insertMention(editor, "folder"),
    },
  ];
  return [...defaults, ...own]
    .filter((item) => item.key in ENTRIES)
    .sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key))
    .map((item) => {
      const { group, title, icon: Icon } = ENTRIES[item.key];
      const badge = "badge" in item ? item.badge : undefined;
      return {
        key: item.key,
        title,
        group,
        icon: <Icon />,
        keys: item.key === "emoji" ? [":"] : badge ? splitBadge(badge) : undefined,
        // The names from before still find it
        aliases: [...(item.aliases ?? []), item.title.toLowerCase()],
        onItemClick: item.onItemClick,
      };
    });
}

/** What the short menu of Quick add shows first, with what can be typed instead */
const SHORT: Record<string, { title: string; keys: string[]; icon?: JSX.Element }> = {
  heading: { title: "Heading", keys: ["#"], icon: <Heading /> },
  bullet_list: { title: "List", keys: ["-"] },
  check_list: { title: "Checklist", keys: ["[", "]"] },
  quote: { title: "Quote", keys: [">"] },
  code_block: { title: "Code", keys: ["```"] },
};
const FILE_ITEMS = ["image", "video", "audio", "file"];

function noteItems(editor: any, onPickFile: () => void): SlashItem[] {
  const items = slashItems(editor)
    .filter((item) => !FILE_ITEMS.includes(item.key))
    .map((item) => ({ ...item, ...SHORT[item.key] }));
  const pick: SlashItem = {
    key: "pick_file",
    title: "Picture or file",
    group: "Media",
    icon: <Image />,
    aliases: [...FILE_ITEMS, "photo", "attachment", "document"],
    onItemClick: onPickFile,
  };
  return [...items, pick];
}

async function findItems(editor: any, query: string, onPickFile?: () => void): Promise<SlashItem[]> {
  const all = onPickFile ? noteItems(editor, onPickFile) : slashItems(editor);
  const text = query.trim().toLowerCase();
  if (!text && onPickFile) {
    // Six rows need no names of groups
    return all
      .filter((item) => item.key in SHORT || item.key === "pick_file")
      .map((item) => ({ ...item, group: "" }));
  }
  const found = filterSuggestionItems(all, query);
  if (!text) return found;
  // A name that starts with it comes first
  const rank = (item: SlashItem) => (item.title.toLowerCase().startsWith(text) ? 0 : 1);
  return found.sort((a, b) => rank(a) - rank(b));
}

/**
 * One lit item, moved by the mouse and by the keys. The text keeps the focus, so the keys are
 * taken before the editor sees them.
 */
function useLitItem<T>(
  items: T[],
  columns: number,
  choose: ((item: T) => void) | undefined,
  idOf: (index: number) => string,
) {
  const editor = useBlockNoteEditor<any, any, any>();
  const [lit, setLit] = useState(0);
  const [seen, setSeen] = useState(items);
  if (seen !== items) {
    setSeen(items);
    setLit(0);
  }
  const latest = useRef({ items, lit, choose });
  latest.current = { items, lit, choose };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const { items, lit, choose } = latest.current;
      if (items.length === 0 || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const steps: Record<string, number> = {
        ArrowDown: columns,
        ArrowUp: -columns,
        ...(columns > 1 && { ArrowRight: 1, ArrowLeft: -1 }),
        PageDown: items.length,
        PageUp: -items.length,
      };
      const step = steps[e.key];
      if (step === undefined && e.key !== "Enter") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (step === undefined) return choose?.(items[lit]);
      const next = lit + step;
      const last = items.length - 1;
      // One column goes round, a grid stops at its ends
      setLit(
        columns === 1 && Math.abs(step) === 1
          ? (next + items.length) % items.length
          : Math.max(0, Math.min(next, last)),
      );
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [columns]);

  useEffect(() => {
    const text = editor.domElement;
    text?.setAttribute("aria-activedescendant", idOf(lit));
    return () => text?.removeAttribute("aria-activedescendant");
  }, [editor, lit, idOf]);

  return [lit, setLit] as const;
}

const slashId = (index: number) => `bn-suggestion-menu-item-${index}`;
const useTrigger = () => useExtensionState(SuggestionMenu);

function SlashList({ items, onItemClick, loadingState }: SuggestionMenuProps<SlashItem>) {
  const state = useTrigger();
  const [lit, setLit] = useLitItem(items, 1, onItemClick, slashId);
  const list = useRef<HTMLDivElement>(null);
  const query = state?.query.trim() ?? "";

  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>(`#${slashId(lit)}`) ?? null;
    if (list.current) placeHighlight(list.current, row);
    // The first row brings its group name along
    if (lit === 0) row?.closest(".overflow-y-auto")?.scrollTo({ top: 0 });
    else row?.scrollIntoView({ block: "nearest" });
  }, [lit, items]);

  if (items.length === 0 && loadingState !== "loaded") return null;
  return (
    <FloatingBox
      rect={() => state?.referencePos}
      width={256}
      room={items.length <= 6 ? 232 : 320}
      id="bn-suggestion-menu"
      role="listbox"
      aria-label="Add to the notes"
      // The focus stays in the text
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={list} className="flex min-h-0 flex-col [&_.overflow-y-auto]:max-h-80">
        {items.length === 0 ? (
          <div className={cn(popupRow, "text-muted-foreground")}>
            <RowContent icon={Search} sub="Keep typing, or press esc">{`Nothing called “${query}”`}</RowContent>
          </div>
        ) : (
          <RowRegion scroll>
            {items.map((item, i) => (
              <div key={item.key} role="presentation">
                {!query && item.group && item.group !== items[i - 1]?.group && <div className={popupLabel}>{item.group}</div>}
                <div
                  id={slashId(i)}
                  role="option"
                  aria-selected={i === lit}
                  data-row=""
                  data-highlighted={i === lit || undefined}
                  className={popupRow}
                  // Not `enter`: rows that scroll under a resting pointer are not chosen
                  onPointerMove={() => i !== lit && setLit(i)}
                  onClick={() => onItemClick?.(item)}
                >
                  <RowContent icon={item.icon} keys={item.keys}>
                    {item.title}
                  </RowContent>
                </div>
              </div>
            ))}
          </RowRegion>
        )}
        {!!query && items.length > 0 && (
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-muted-foreground">↩ to add, esc to close</p>
        )}
      </div>
    </FloatingBox>
  );
}

const EMOJI_COLUMNS = 7;
const emojiId = (index: number) => `bn-grid-suggestion-menu-item-${index}`;

function EmojiGrid({ items, onItemClick, loadingState }: GridSuggestionMenuProps<DefaultReactGridSuggestionItem>) {
  const state = useTrigger();
  const [lit, setLit] = useLitItem(items, EMOJI_COLUMNS, onItemClick, emojiId);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    grid.current?.querySelector(`#${emojiId(lit)}`)?.scrollIntoView({ block: "nearest" });
  }, [lit]);
  const query = state?.query.trim() ?? "";
  if (items.length === 0 && loadingState !== "loaded") return null;
  return (
    <FloatingBox
      rect={() => state?.referencePos}
      width={294}
      room={220}
      id="bn-suggestion-menu"
      role="listbox"
      aria-label="Emoji"
      onMouseDown={(e) => e.preventDefault()}
    >
      <p className={popupLabel}>{items.length > 0 ? `Emoji, “${query}”` : `No emoji called “${query}”`}</p>
      <div ref={grid} className="grid max-h-56 min-h-0 grid-cols-7 overflow-y-auto px-1">
        {items.map((item, i) => (
          <div
            key={`${item.id} ${i}`}
            id={emojiId(i)}
            role="option"
            aria-selected={i === lit}
            className={cn(
              "grid size-[38px] cursor-default place-items-center rounded-[10px] text-xl transition-colors duration-100",
              i === lit && "bg-blue-soft",
            )}
            onPointerMove={() => i !== lit && setLit(i)}
            onClick={() => onItemClick?.(item)}
          >
            {item.icon ?? item.id}
          </div>
        ))}
      </div>
    </FloatingBox>
  );
}

/** What "/" and ":" open while typing. */
export function TypingMenus({ onPickFile }: { onPickFile?: () => void }) {
  const editor = useBlockNoteEditor<any, any, any>();
  const [getItems] = useState(() => (query: string) => findItems(editor, query, onPickFile));
  const [getEmoji] = useState(() => (query: string) => getDefaultReactEmojiPickerItems(editor, query));
  return (
    <>
      <SuggestionMenuController
        triggerCharacter="/"
        getItems={getItems}
        suggestionMenuComponent={SlashList}
        onItemClick={(item) => item.onItemClick()}
        shouldOpen={(state) => !state.selection.$from.parent.type.isInGroup("tableContent")}
      />
      <GridSuggestionMenuController
        triggerCharacter=":"
        columns={EMOJI_COLUMNS}
        minQueryLength={2}
        getItems={getEmoji}
        gridSuggestionMenuComponent={EmojiGrid}
      />
    </>
  );
}
