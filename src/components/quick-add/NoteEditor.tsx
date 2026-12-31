import { useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { BlockNoteEditor as Editor } from "@blocknote/core";
import { FormattingToolbarExtension, SuggestionMenu } from "@blocknote/core/extensions";
import { en } from "@blocknote/core/locales";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import "@/components/editor/editor.css";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { X } from "lucide-react";
import { EditorMenus, NO_DEFAULT_MENUS } from "@/components/editor/EditorMenus";
import { useFileUrls } from "@/components/editor/fileUrls";
import { uploadToStore } from "@/components/editor/images";
import { MenuRoomContext } from "@/components/editor/menuRoom";
import { editorSchema, parseEditorContent, type NotesEditor } from "@/components/editor/schema";
import { withSystemDialog } from "@/components/editor/systemDialog";
import { Button } from "@/components/ui/button";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { errorText } from "@/lib/errors";
import { forgetFiles } from "@/lib/quickAdd/forgetFiles";
import { isBlankBlock, type NoteBlock } from "@/lib/quickAdd/note";
import { isPicture, storeBlob, storedFileUrl, storePath, type StoredFile } from "@/lib/storedFiles";
import { useResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { NoteBar } from "./NoteBar";
import { TidyStrip } from "./TidyStrip";
import { useTidy } from "./useTidy";

export interface NoteHandle {
  focus: (at?: "start" | "end") => void;
  get: () => string;
  /** Replaces everything, without `onChange` */
  set: (note: string | null) => void;
  /** Pictures go into the text at the cursor, other files are handed to `onFiles` */
  insertFiles: (files: StoredFile[]) => void;
}

interface NoteEditorProps {
  /** Read once. Use `set` or a new `key` to show another one. */
  note: string | null;
  /** The user or Tidy up changed it. Call `getNote` when saving. */
  onChange: (getNote: () => string) => void;
  /** Files beside the text. The parent shows them. */
  files: StoredFile[];
  onFiles: (files: StoredFile[]) => void;
  /** Leave it out for a note without Tidy up */
  tidy?: {
    title: string;
    onTitle: (title: string) => void;
    /** Ask whether a pasted note should be tidied up */
    offer?: boolean;
    /** The question was answered */
    onOfferDone?: () => void;
  };
  /** Which height the window needs for an open menu, null when none is open */
  onRoom?: (height: number | null) => void;
  /** Up on the first line, or Backspace in an empty note */
  onLeaveUp?: () => void;
  autoFocus?: boolean;
  /** The format bar under the text */
  toolbar?: boolean;
  /** Such as the padding of the text */
  textClassName?: string;
  barClassName?: string;
  className?: string;
  ref?: Ref<NoteHandle>;
}

const dictionary = {
  ...en,
  placeholders: { ...en.placeholders, default: "", emptyDocument: "Write a note, or / for more" },
};

interface Failure {
  title: string;
  reason: string;
  retry?: () => void;
}

type Pasted = { name: string; store: () => Promise<StoredFile> };

/** A note in the look of Quick add: the editor of the project pages, smaller, with its bar always there. */
export function NoteEditor({
  note,
  onChange,
  files,
  onFiles,
  tidy: tidyOptions,
  onRoom,
  onLeaveUp,
  autoFocus,
  toolbar = true,
  textClassName,
  barClassName,
  className,
  ref,
}: NoteEditorProps) {
  const theme = useResolvedTheme();
  const resolveFileUrl = useFileUrls();
  const [failure, setFailure] = useState<Failure | null>(null);

  // The editor is made once, and calls what is newest
  const latest = useRef({ files, onFiles, onChange, onRoom });
  latest.current = { files, onFiles, onChange, onRoom };
  const askRoom = useCallback((height: number | null) => latest.current.onRoom?.(height), []);
  const focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onPaste = useRef<(event: ClipboardEvent, paste: () => boolean | undefined) => boolean | undefined>(null);

  const [editor] = useState(() => {
    const create = (blocks: unknown) =>
      Editor.create({
        schema: editorSchema,
        dictionary,
        initialContent: blocks as (typeof editorSchema.PartialBlock)[] | undefined,
        uploadFile: uploadToStore,
        resolveFileUrl,
        pasteHandler: ({ event, defaultPasteHandler }) => onPaste.current?.(event, defaultPasteHandler),
      }) as NotesEditor;
    try {
      return create(parseEditorContent(note));
    } catch (err) {
      // JSON, but not blocks this editor knows. Show it rather than lose it.
      console.error("Unreadable note", err);
      return create([{ type: "paragraph", content: note }]);
    }
  });
  const [isEmpty, setIsEmpty] = useState(() => isEmptyEditor(editor));

  const isReplacing = useRef(false);
  const getNote = () => JSON.stringify(editor.document);
  const replaceNote = (next: string | null) => {
    isReplacing.current = true;
    try {
      const blocks = parseEditorContent(next) ?? [{ type: "paragraph" }];
      editor.replaceBlocks(editor.document, blocks as Parameters<typeof editor.replaceBlocks>[1]);
    } finally {
      isReplacing.current = false;
    }
    setIsEmpty(isEmptyEditor(editor));
  };
  const tellChange = () => {
    // Taken now, because the editor may be gone by the time this is saved.
    const blocks = editor.document;
    latest.current.onChange(() => JSON.stringify(blocks));
  };

  const tidy = useTidy({
    title: tidyOptions?.title,
    onTitle: tidyOptions?.onTitle,
    getNote,
    showNote: (next) => {
      replaceNote(next);
      tellChange();
    },
  });
  const isLocked = tidy.state.step === "working";

  const handleChange = () => {
    if (isReplacing.current) return;
    setIsEmpty(isEmptyEditor(editor));
    tidy.noteEdited();
    tellChange();
  };

  // ── Files ─────────────────────────────────────────────────────────

  // A picture that was taken out of the text again is only a file that nobody finds
  const shownFiles = useRef<string[]>([]);
  useEffect(() => () => forgetFiles(shownFiles.current), []);

  const insertFiles = (added: StoredFile[]) => {
    const pictures = added.filter(isPicture);
    shownFiles.current.push(...pictures.map((file) => file.id));
    if (pictures.length < added.length) {
      latest.current.onFiles([...latest.current.files, ...added.filter((file) => !isPicture(file))]);
    }
    if (pictures.length === 0) return;
    const { block } = editor.getTextCursorPosition();
    const blocks = pictures.map(
      (file) => ({ type: "image", props: { name: file.name, url: storedFileUrl(file) } }) as const,
    );
    const inserted = isBlankBlock(block as NoteBlock)
      ? editor.replaceBlocks([block], blocks).insertedBlocks
      : editor.insertBlocks(blocks, block, "after");
    const last = inserted[inserted.length - 1];
    // So writing goes on below it
    const next = editor.getNextBlock(last) ?? editor.insertBlocks([{ type: "paragraph" }], last, "after")[0];
    editor.setTextCursorPosition(next, "start");
  };

  const addAll = async (sources: Pasted[]) => {
    setFailure(null);
    const failed: Pasted[] = [];
    let reason = "";
    // One after another: a big one takes a lot of memory
    for (const source of sources) {
      try {
        insertFiles([await source.store()]);
      } catch (err) {
        console.error(`Couldn't add ${source.name}`, err);
        failed.push(source);
        reason = errorText(err);
      }
    }
    if (failed.length > 0) {
      const what = failed.length === 1 ? failed[0].name : `${failed.length} files`;
      setFailure({ title: `Couldn't add ${what}`, reason, retry: () => void addAll(failed) });
    }
  };

  const pickFiles = async () => {
    try {
      const paths = await withSystemDialog(() => openDialog({ multiple: true }));
      if (!paths) return;
      await addAll(paths.map((path) => ({ name: path.split(/[\\/]/).pop() ?? path, store: () => storePath(path) })));
      editor.focus();
    } catch (err) {
      setFailure({ title: "Couldn't open the file dialog", reason: errorText(err), retry: () => void pickFiles() });
    }
  };
  const pickRef = useRef(pickFiles);
  pickRef.current = pickFiles;
  const onPickFile = useCallback(() => void pickRef.current(), []);

  /** Pictures that came inside formatted text carry their bytes with them. Those belong in a file. */
  const storePastedPictures = async () => {
    const carried: { id: string; name: string; url: string }[] = [];
    editor.forEachBlock((block) => {
      if (block.type === "image" && /^(data|blob):/.test(block.props.url)) {
        carried.push({ id: block.id, name: block.props.name || "Picture", url: block.props.url });
      }
      return true;
    });
    for (const { id, name, url } of carried) {
      try {
        const file = await storeBlob(name, await (await fetch(url)).blob());
        shownFiles.current.push(file.id);
        if (editor.getBlock(id)) editor.updateBlock(id, { props: { url: storedFileUrl(file) } });
      } catch (err) {
        console.error("Couldn't keep a pasted picture", err);
        if (editor.getBlock(id)) editor.removeBlocks([id]);
        setFailure({
          title: "Couldn't keep a pasted picture",
          reason: "Copy the picture alone, then paste it again.",
        });
      }
    }
  };

  onPaste.current = (event, paste) => {
    const data = event.clipboardData;
    const pasted = Array.from(data?.files ?? []);
    // Office programs add a picture of the text that was copied
    const isText = data?.types.includes("text/html") && !!data.getData("text/plain").trim();
    if (pasted.length > 0 && !isText) {
      void addAll(pasted.map((file) => ({ name: file.name, store: () => storeBlob(file.name, file) })));
      return true;
    }
    const done = paste() ?? false;
    void storePastedPictures();
    return done;
  };

  // ── Keys and focus ────────────────────────────────────────────────

  const focus = (at: "start" | "end" = "end") => {
    clearTimeout(focusTimer.current);
    // It can take the focus a moment after it is in the page, and no event says when
    if (editor.headless) {
      focusTimer.current = setTimeout(() => focus(at), 5);
      return;
    }
    const blocks = editor.document;
    editor.setTextCursorPosition(at === "start" ? blocks[0] : blocks[blocks.length - 1], at);
    editor.focus();
  };

  useImperativeHandle(ref, () => ({
    focus,
    get: getNote,
    set: (next) => {
      tidy.close();
      setFailure(null);
      replaceNote(next);
    },
    insertFiles,
  }));

  useEffect(() => {
    if (autoFocus) focus();
    return () => clearTimeout(focusTimer.current);
    // Only when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The Stop button had the focus, and goes away when the text can be changed again
  const wasLocked = useRef(false);
  useEffect(() => {
    if (wasLocked.current && !isLocked && document.activeElement === document.body) focus();
    wasLocked.current = isLocked;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLocked]);

  /** Escape closes what is open here first. After that it belongs to the window. */
  const handleKeyDownCapture = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const menu = editor.getExtension(SuggestionMenu);
    const bar = editor.getExtension(FormattingToolbarExtension);
    if (menu?.shown()) menu.closeMenu();
    else if (bar?.store.state) bar.store.setState(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!onLeaveUp || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "ArrowUp" && !(e.key === "Backspace" && isEmpty)) return;
    const [first] = editor.document;
    if (editor.getTextCursorPosition().block.id !== first.id) return;
    if (!editor.prosemirrorView.endOfTextblock("up")) return;
    e.preventDefault();
    onLeaveUp();
  };

  const { state } = tidy;
  const isOffered = !!tidyOptions?.offer && state.step === "idle" && tidy.isReady && !isEmpty;
  const canStart = state.step === "idle" ? !isOffered : state.step === "done" && state.edited;
  const startTidy = () => {
    tidyOptions?.onOfferDone?.();
    void tidy.run();
  };

  return (
    <div data-note-editor className={cn("flex min-h-0 flex-col", className)}>
      {tidyOptions && (
        <TidyStrip
          state={state}
          offer={isOffered}
          onRun={startTidy}
          onClose={() => {
            tidyOptions.onOfferDone?.();
            tidy.close();
          }}
          onCompare={tidy.compare}
          onPutBack={() => {
            tidy.putBack();
            focus();
          }}
        />
      )}
      <div
        data-note-scroll
        className={cn("min-h-0 flex-1 overflow-y-auto transition-opacity", textClassName, isLocked && "opacity-50")}
        onKeyDownCapture={handleKeyDownCapture}
        onKeyDown={handleKeyDown}
        // The empty space below the text belongs to it too
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget || isLocked) return;
          e.preventDefault();
          focus();
        }}
      >
        <MenuRoomContext.Provider value={askRoom}>
          <BlockNoteView
            className="note-editor"
            editor={editor}
            editable={!isLocked}
            onChange={handleChange}
            theme={theme}
            {...NO_DEFAULT_MENUS}
          >
            <EditorMenus kind="note" onPickFile={onPickFile} />
          </BlockNoteView>
        </MenuRoomContext.Provider>
      </div>
      <NoticeSlot className="px-3 pb-2">
        {failure && (
          <Notice
            title={failure.title}
            className="items-center py-1.5 pr-1.5"
            action={
              <span className="flex shrink-0 items-center">
                {failure.retry && (
                  <Button size="xs" variant="ghost" onClick={failure.retry}>
                    Try again
                  </Button>
                )}
                <Button size="icon-xs" variant="ghost" aria-label="Dismiss" onClick={() => setFailure(null)}>
                  <X />
                </Button>
              </span>
            }
          >
            {failure.reason}
          </Notice>
        )}
      </NoticeSlot>
      {toolbar && (
        <NoteBar
          editor={editor}
          onPickFile={onPickFile}
          onTidy={tidyOptions && tidy.isReady && !isEmpty && canStart ? startTidy : undefined}
          disabled={isLocked}
          className={barClassName}
        />
      )}
    </div>
  );
}

const isEmptyEditor = (editor: NotesEditor) => (editor.document as NoteBlock[]).every(isBlankBlock);
