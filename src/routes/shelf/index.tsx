import { useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { PackagePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTabKeydown } from "@/components/layout/TabActive";
import type { NoteHandle } from "@/components/quick-add/NoteEditor";
import { addFiles, addText, keepFiles, type NewFile } from "@/components/shelf/addToShelf";
import { isBusy } from "@/components/shelf/busy";
import { dropEdits, saveEdits } from "@/components/shelf/edits";
import type { ItemActions } from "@/components/shelf/itemMenu";
import { ShelfDetail, type Answer } from "@/components/shelf/ShelfDetail";
import { ShelfList } from "@/components/shelf/ShelfList";
import { EmptyShelf, GoneItem, QuickAddButton, ShelfSkeleton } from "@/components/shelf/ShelfStates";
import { neighbour, nextAfter, shelfKey } from "@/components/shelf/sorting";
import { useIncoming } from "@/components/shelf/useIncoming";
import { SkeletonSwap } from "@/components/ui/motion";
import { PageHeader } from "@/components/ui/page-header";
import { ErrorState } from "@/components/ui/view-state";
import type { ShelfItem } from "@/db/queries/shelf";
import { useShelf } from "@/hooks/useShelf";
import { useToday } from "@/hooks/useToday";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { removeFromShelf, shelfToPage, shelfToTask, type Saved } from "@/lib/quickAdd/save";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/shelf/")({
  component: () => null,
});

const FAILED: Record<Answer, string> = {
  task: "Couldn't make a task",
  project: "Couldn't save it to the project",
  delete: "Couldn't delete it",
};

const DeletedMark = () => (
  <span className="grid size-8 place-items-center rounded-[10px] bg-danger-soft text-danger-ink">
    <Trash2 className="size-4" />
  </span>
);

export function ShelfPage() {
  const { items, error, load, refresh } = useShelf();
  useToday(); // "Today" becomes "Yesterday" at midnight
  const page = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const note = useRef<NoteHandle>(null);

  const [openId, setOpenId] = useState<string | null>(null);
  /** In a small window the list and the item take turns */
  const [view, setView] = useState<"list" | "item">("list");
  const [mode, setMode] = useState<"task" | "project" | null>(null);
  /** The item that somebody asked a note for */
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [working, setWorking] = useState<{ id: string; answer: Answer } | null>(null);
  const [adding, setAdding] = useState(0);

  if (openId === null && items && items.length > 0) setOpenId(items[0].id);
  const ids = items?.map((item) => item.id) ?? [];
  const found = items?.find((item) => item.id === openId);
  // What was open last and what stood around it, for when it leaves the list
  const last = useRef<{ item: ShelfItem; ids: string[] } | null>(null);
  if (found) last.current = { item: found, ids };
  // While it is sorted it leaves the list before the next one opens
  const open = found ?? (working?.id === openId ? last.current?.item : undefined);

  // For what goes on after a wait
  const now = useRef({ openId, mode, isWorking: false });
  now.current.openId = openId;
  now.current.mode = mode;

  const goneId = items && openId && !open ? openId : null;
  useEffect(() => {
    if (goneId) dropEdits(goneId);
  }, [goneId]);

  const show = (id: string | null) => {
    setOpenId(id);
    setMode(null);
    setNoteFor(null);
  };

  /** With a key: the row gets the focus too, when it was in the list or nowhere */
  const showRow = (id: string | null) => {
    show(id);
    if (id === null) return;
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-shelf-id="${id}"]`);
      row?.scrollIntoView({ block: "nearest" });
      const focused = document.activeElement;
      if (focused === document.body || list.current?.contains(focused)) row?.focus({ preventScroll: true });
    });
  };

  const openItem = (id: string) => {
    show(id);
    setView("item");
    // The row is hidden now in a small window. Elsewhere there is no way back to focus.
    requestAnimationFrame(() => page.current?.querySelector<HTMLElement>("[data-shelf-back]")?.focus());
  };
  const backToList = () => {
    setView("list");
    showRow(openId);
  };

  const sort = async (item: ShelfItem, answer: Answer, run: () => Promise<Saved>) => {
    if (now.current.isWorking) return;
    now.current.isWorking = true;
    const before = ids;
    setWorking({ id: item.id, answer });
    try {
      await saveEdits(item.id);
      const saved = await run();
      // It worked, also when the list can't be read again
      const left = await load().then(
        (rows) => rows.map((row) => row.id),
        () => before,
      );
      const next = nextAfter(before, item.id, left);
      if (now.current.openId === item.id) showRow(next);
      if (next === null) setView("list");
      const undo = async () => {
        try {
          await saved.undo();
          await load();
          showRow(item.id);
        } catch (err) {
          toastError("Couldn't undo", err, () => void undo());
        }
      };
      toast.success(saved.text, {
        description: saved.detail,
        ...(answer === "delete" && { icon: <DeletedMark /> }),
        action: { label: "Undo", onClick: () => void undo() },
      });
    } catch (err) {
      toastError(FAILED[answer], err);
    } finally {
      now.current.isWorking = false;
      setWorking(null);
    }
  };

  const remove = (item: ShelfItem) => void sort(item, "delete", () => removeFromShelf(item));
  const openFoot = (id: string, foot: "task" | "project") => {
    show(id);
    setView("item");
    setMode(foot);
  };
  const actions: ItemActions = {
    makeTask: (item) => openFoot(item.id, "task"),
    saveToProject: (item) => openFoot(item.id, "project"),
    addNote: (item) => {
      show(item.id);
      setView("item");
      setNoteFor(item.id);
      // One that is there already doesn't take the focus by itself
      requestAnimationFrame(() => note.current?.focus("end"));
    },
    remove,
  };

  useTabKeydown((e) => {
    if (e.defaultPrevented || !items || items.length === 0) return;
    if (e.key === "Escape" && view === "item" && !isBusy(e.target)) return backToList();
    const key = shelfKey(e, isBusy(e.target));
    if (!key) return;
    e.preventDefault();
    if (key === "next" || key === "previous") {
      const step = key === "next" ? 1 : -1;
      showRow(goneId ? nextAfter(last.current?.ids ?? [], goneId, ids) : neighbour(ids, openId, step));
    } else if (open && key === "delete") remove(open);
    else if (open && key !== "delete") {
      setView("item");
      setMode(key);
    }
  });

  useOpenIntent("shelf", (intent) => {
    if (intent.type !== "open") return;
    show(intent.id);
    setView("item");
  });

  /** Adds something, and opens it unless the user is busy with another one */
  const add = async (save: () => Promise<Saved | null>) => {
    const before = new Set(ids);
    setAdding((n) => n + 1);
    try {
      const saved = await save();
      if (!saved) return;
      const added = (await load()).find((item) => !before.has(item.id));
      if (added && now.current.mode === null && !isBusy(document.activeElement)) showRow(added.id);
      else toast.success(saved.text);
    } catch (err) {
      toastError("Couldn't add it to the Shelf", err);
    } finally {
      setAdding((n) => n - 1);
    }
  };
  const isOver = useIncoming(page, {
    onText: (text) => void add(() => addText(text)),
    onFiles: (files: NewFile[], source, onNote) => {
      const target = note.current;
      if (onNote && target) void keepFiles(files).then((kept) => kept.length > 0 && target.insertFiles(kept));
      else void add(() => addFiles(files, source));
    },
  });

  const isEmpty = items?.length === 0;
  const inItem = view === "item" && !isEmpty && items !== null;
  return (
    <div ref={page} className="@container/shelf relative flex h-full flex-col overflow-hidden">
      <PageHeader
        title="Shelf"
        subtitle={
          adding > 0
            ? "Adding to the Shelf"
            : items
              ? isEmpty
                ? "Everything is sorted"
                : `${items.length} thing${items.length === 1 ? "" : "s"} to sort`
              : error
                ? "Your things couldn't be loaded"
                : "Loading your things"
        }
        actions={!isEmpty && <QuickAddButton />}
        className={cn(inItem && "@max-[720px]/shelf:hidden")}
      />

      <SkeletonSwap
        loading={!items && !error}
        skeleton={<ShelfSkeleton />}
        className="min-h-0 flex-1 grid-rows-1 px-6 pt-1 pb-5 *:min-h-0 @max-[720px]/shelf:px-3 @max-[720px]/shelf:pb-3"
      >
        {!items ? (
          <ErrorState className="surface-card h-full" title="Couldn't load the Shelf" error={error} onRetry={refresh} />
        ) : isEmpty ? (
          <EmptyShelf />
        ) : (
          <div className="flex h-full gap-4">
            <ShelfList
              ref={list}
              items={items}
              openId={openId}
              onOpen={openItem}
              actions={actions}
              className={cn(
                "w-[clamp(240px,30%,316px)] shrink-0 @max-[720px]/shelf:w-full @max-[720px]/shelf:pb-20",
                inItem && "@max-[720px]/shelf:hidden",
              )}
            />
            {open ? (
              <ShelfDetail
                key={open.id}
                item={open}
                position={{ index: Math.max(0, (last.current?.ids ?? ids).indexOf(open.id)), count: (last.current?.ids ?? ids).length }}
                onStep={(step) => showRow(neighbour(ids, open.id, step))}
                onBack={backToList}
                mode={mode}
                onMode={setMode}
                working={working?.id === open.id ? working.answer : null}
                onTask={(meaning) => void sort(open, "task", () => shelfToTask(open, meaning))}
                onPage={(target) => void sort(open, "project", () => shelfToPage(open, target))}
                actions={actions}
                wantsNote={noteFor === open.id}
                noteRef={note}
                className={cn(!inItem && "@max-[720px]/shelf:hidden")}
              />
            ) : (
              <GoneItem
                onNext={() => showRow(goneId && nextAfter(last.current?.ids ?? [], goneId, ids))}
                className={cn(
                  "surface-card grid min-w-0 flex-1 place-items-center",
                  !inItem && "@max-[720px]/shelf:hidden",
                )}
              />
            )}
          </div>
        )}
      </SkeletonSwap>

      {isOver && (
        <div className="pointer-events-none absolute inset-2 z-40 grid place-items-center rounded-3xl border-2 border-dashed border-primary bg-blue-soft/85 text-blue-ink">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <PackagePlus className="size-5" />
            Drop it on the Shelf
          </p>
        </div>
      )}
    </div>
  );
}
