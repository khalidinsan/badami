import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Delete, MoreHorizontal, NotebookPen, SquareCheckBig, Trash2 } from "lucide-react";
import { TitleField } from "@/components/editor/TitleField";
import { SaveStatus } from "@/components/projects/SaveStatus";
import type { NoteHandle } from "@/components/quick-add/NoteEditor";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "@/components/ui/tooltip";
import { updateShelfItem, type ShelfItem } from "@/db/queries/shelf";
import { hasPendingAutosave, useAutosave } from "@/lib/autosave";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { isEmptyNote, noteText } from "@/lib/quickAdd/note";
import type { Meaning } from "@/lib/quickAdd/types";
import { isPicture, type StoredFile } from "@/lib/storedFiles";
import { cn } from "@/lib/utils";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { ButtonKey } from "./ButtonKey";
import { noteKey, titleKey } from "./edits";
import { FileCard, LinkCard, MissingFile, Pictures, useFilePlaces } from "./FileParts";
import { useItemMenu, type ItemActions } from "./itemMenu";
import { ProjectMenu, type PageTarget } from "./ProjectMenu";
import { cameFrom, describeFiles, THIS_COMPUTER } from "./shelfText";
import { TaskForm } from "./TaskForm";

// The editor is big, and most things on the Shelf have no note
const NoteEditor = lazy(() => import("@/components/quick-add/NoteEditor").then((m) => ({ default: m.NoteEditor })));

export type Answer = "task" | "project" | "delete";

interface ShelfDetailProps {
  item: ShelfItem;
  /** "1 of 4" */
  position: { index: number; count: number };
  onStep: (step: 1 | -1) => void;
  /** To the list, in a small window */
  onBack: () => void;
  /** What is open in the foot */
  mode: "task" | "project" | null;
  onMode: (mode: "task" | "project" | null) => void;
  /** The answer that is being carried out */
  working: Answer | null;
  onTask: (meaning: Meaning) => void;
  onPage: (target: PageTarget) => void;
  actions: ItemActions;
  /** Somebody asked for a note on an item without one */
  wantsNote: boolean;
  noteRef: RefObject<NoteHandle | null>;
  className?: string;
}

/** One thing of the Shelf. Give it a `key`, so that every item starts with its own fields. */
export function ShelfDetail({
  item,
  position,
  onStep,
  onBack,
  mode,
  onMode,
  working,
  onTask,
  onPage,
  actions,
  wantsNote,
  noteRef,
  className,
}: ShelfDetailProps) {
  const { id, url, files, content } = item;
  const { menuOf, onCloseAutoFocus } = useItemMenu(actions);
  const save = async (change: Parameters<typeof updateShelfItem>[1]) => {
    await updateShelfItem(id, change);
    emitDataChanged("shelf", id);
  };

  const [title, setTitle] = useState(item.title);
  const titleSave = useAutosave<string>(titleKey(id), (text) => save({ title: text }));
  // Another window, or the name of a web page that arrived
  const shownTitle = useRef(item.title);
  useEffect(() => {
    if (item.title === shownTitle.current) return;
    shownTitle.current = item.title;
    if (!hasPendingAutosave(titleKey(id))) setTitle(item.title);
  }, [id, item.title]);
  const editTitle = (text: string) => {
    setTitle(text);
    if (text.trim()) titleSave.schedule(text.trim());
  };

  const noteSave = useAutosave<string>(noteKey(id), (note) => save({ content: isEmptyNote(note) ? null : note }));
  const [noteOpen, setNoteOpen] = useState(content !== null || (!url && files.length === 0));
  // Stays once it is there, also when all of its text is deleted
  if (!noteOpen && (content !== null || wantsNote)) setNoteOpen(true);

  const places = useFilePlaces(files);
  const [size, setSize] = useState<string>();
  const missing = files.filter((f) => places[f.id] === null);
  const pictures = files.filter((f) => isPicture(f) && places[f.id] !== null);
  const others = files.filter((f) => !isPicture(f) && places[f.id] !== null);
  const isHere = files.some((f) => places[f.id]);

  const facts = [
    cameFrom(item),
    files.length > (others.length === 1 ? 1 : 0) && isHere && describeFiles(files, size),
    isHere && `On ${THIS_COMPUTER} only`,
  ].filter(Boolean);

  return (
    <article
      aria-label={item.title}
      inert={working !== null}
      className={cn("surface-card @container/detail flex min-w-0 flex-1 flex-col", className)}
    >
      <header className="flex shrink-0 items-start gap-2 px-5 pt-4 pb-3 @max-[640px]/detail:px-4">
        <Button
          variant="secondary"
          size="icon-sm"
          data-shelf-back
          aria-label="Back to the list"
          onClick={onBack}
          className="-ml-1 hidden @max-[720px]/shelf:inline-flex"
        >
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <TitleField
            value={title}
            onChange={editTitle}
            onBlur={() => {
              if (!title.trim()) setTitle(item.title);
              void titleSave.flush();
            }}
            label="Title"
            className="-mx-1 w-[calc(100%+8px)] rounded-lg px-1 text-xl leading-7 focus-visible:bg-well"
          />
          <div className="flex min-h-4 items-center gap-2 text-xs leading-4 text-muted-foreground">
            <p className="min-w-0 truncate">{facts.join(". ")}</p>
            <SaveStatus autosaves={[titleSave, noteSave]} className="shrink-0" />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground tabular-nums">
            {position.index + 1} of {position.count}
          </span>
          <Tip label="The one above" keys="↑">
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="The one above"
              disabled={position.index === 0}
              onClick={() => onStep(-1)}
              className="@max-[720px]/shelf:hidden"
            >
              <ArrowUp />
            </Button>
          </Tip>
          <Tip label="The one below" keys="↓">
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label="The one below"
              disabled={position.index === position.count - 1}
              onClick={() => onStep(1)}
              className="@max-[720px]/shelf:hidden"
            >
              <ArrowDown />
            </Button>
          </Tip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="More" className="aria-expanded:bg-track">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" menu={() => menuOf(item)} onCloseAutoFocus={onCloseAutoFocus} />
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-5 pb-4 @max-[640px]/detail:px-4">
        {pictures.length > 0 && <Pictures files={pictures} places={places} onSize={setSize} />}
        {url && <LinkCard url={url} title={item.title} />}
        {others.map((file) => {
          const path = places[file.id];
          return path ? (
            <FileCard key={file.id} file={file} path={path} />
          ) : (
            <div key={file.id} className="h-16 shrink-0 rounded-2xl bg-well" />
          );
        })}
        {missing.map((file) => (
          <MissingFile key={file.id} name={files.length === 1 && file.name === item.title ? undefined : file.name} />
        ))}
        {noteOpen ? (
          <NoteSection
            item={item}
            title={title}
            onTitle={editTitle}
            onChange={noteSave.schedule}
            onFiles={(next) =>
              void save({ files: next }).catch((err) => toastError("Couldn't save the files of this note", err))
            }
            autoFocus={wantsNote}
            noteRef={noteRef}
          />
        ) : (
          <Button variant="ghost" size="sm" className="self-start" onClick={() => actions.addNote(item)}>
            <NotebookPen />
            Add a note
          </Button>
        )}
      </div>

      <Foot
        item={item}
        mode={mode}
        onMode={onMode}
        working={working}
        hasNext={position.count > 1}
        onTask={onTask}
        onPage={onPage}
        onDelete={() => actions.remove(item)}
      />
    </article>
  );
}

function NoteSection({
  item,
  title,
  onTitle,
  onChange,
  onFiles,
  autoFocus,
  noteRef,
}: {
  item: ShelfItem;
  title: string;
  onTitle: (title: string) => void;
  onChange: (getNote: () => string) => void;
  onFiles: (files: StoredFile[]) => void;
  autoFocus: boolean;
  noteRef: RefObject<NoteHandle | null>;
}) {
  // Moving through the list with a held key must not wait for an editor each time
  const ready = useDeferredValue(true, false);
  const root = useRef<HTMLElement>(null);
  // A change from another window, unless somebody writes here
  const shown = useRef(item.content);
  useEffect(() => {
    if (item.content === shown.current) return;
    shown.current = item.content;
    if (hasPendingAutosave(noteKey(item.id)) || root.current?.contains(document.activeElement)) return;
    if (noteRef.current && noteRef.current.get() !== item.content) noteRef.current.set(item.content);
  }, [item.id, item.content, noteRef]);

  return (
    <section ref={root} aria-label="Note" className="flex min-h-[170px] flex-1 flex-col overflow-hidden rounded-2xl bg-well">
      {ready && (
        <Suspense>
          <NoteEditor
            ref={noteRef}
            note={item.content}
            onChange={onChange}
            files={item.files}
            onFiles={onFiles}
            tidy={{ title, onTitle }}
            autoFocus={autoFocus}
            className="min-h-0 flex-1"
            textClassName="p-4"
          />
        </Suspense>
      )}
    </section>
  );
}

function Foot({
  item,
  mode,
  onMode,
  working,
  hasNext,
  onTask,
  onPage,
  onDelete,
}: Pick<ShelfDetailProps, "item" | "mode" | "onMode" | "working" | "onTask" | "onPage"> & {
  hasNext: boolean;
  onDelete: () => void;
}) {
  // The round button of Badami AI stands in this corner while its chat is closed
  const hasAiButton = useAiWidgetStore((s) => !s.open);
  return (
    <footer
      className={cn(
        "flex shrink-0 items-center gap-2 rounded-b-2xl bg-well px-5 py-3 @max-[640px]/detail:px-4",
        hasAiButton && "pr-[68px] @max-[640px]/detail:pr-[72px]",
      )}
    >
      {mode === "task" ? (
        <TaskForm
          item={item}
          saving={working === "task"}
          hasNext={hasNext}
          onSave={onTask}
          onCancel={() => onMode(null)}
        />
      ) : (
        <>
          <Button onClick={() => onMode("task")}>
            <SquareCheckBig />
            Make a task
            <ButtonKey onLead>T</ButtonKey>
          </Button>
          <ProjectMenu
            open={mode === "project"}
            onOpenChange={(open) => onMode(open ? "project" : null)}
            title={item.title}
            text={`${item.title}\n${noteText(item.content)}`}
            saving={working === "project"}
            onPick={onPage}
          />
          <Tip label="Delete" keys="⌫">
            <Button
              variant="destructive"
              aria-label="Delete"
              loading={working === "delete"}
              onClick={onDelete}
              className="ml-auto @max-[560px]/detail:size-9 @max-[560px]/detail:px-0"
            >
              <Trash2 />
              <span className="@max-[560px]/detail:hidden">{working === "delete" ? "Deleting" : "Delete"}</span>
              <span className="@max-[560px]/detail:hidden">
                <ButtonKey>
                  <Delete />
                </ButtonKey>
              </span>
            </Button>
          </Tip>
        </>
      )}
    </footer>
  );
}
