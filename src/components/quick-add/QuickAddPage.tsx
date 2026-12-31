import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { ArrowBigUp, CircleAlert, CircleCheck, Download, History, Maximize2, Minimize2, Plus } from "lucide-react";
import { Keys } from "@/components/ui/keys";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { Toaster } from "@/components/ui/sonner";
import { errorText, toastError } from "@/lib/errors";
import { isModKey } from "@/lib/modKey";
import { isMacOS } from "@/lib/platform";
import {
  draftAge,
  isEmptyDraft,
  joinNotes,
  loadDraft,
  newDraft,
  splitPasted,
  storeDraft,
} from "@/lib/quickAdd/draft";
import { forgetFiles } from "@/lib/quickAdd/forgetFiles";
import { readDraft } from "@/lib/quickAdd/meaning";
import { fileIdsIn, isEmptyNote } from "@/lib/quickAdd/note";
import { saveDraft, type Saved } from "@/lib/quickAdd/save";
import type { Destination, Draft } from "@/lib/quickAdd/types";
import { quickAddWindow } from "@/lib/quickAdd/window";
import { storeBlob, storePath, type StoredFile } from "@/lib/storedFiles";
import { useSettingsStore } from "@/stores/settingsStore";
import { FileCards } from "./FileCards";
import { GoesTo, type GoesToHandle } from "./GoesTo";
import type { NoteHandle } from "./NoteEditor";
import { useQuickProjects } from "./projects";
import { QuickLine, type QuickLineHandle } from "./QuickLine";
import { useWindowFit } from "./useWindowFit";

const loadEditor = () => import("./NoteEditor").then((module) => ({ default: module.NoteEditor }));
const NoteEditor = lazy(loadEditor);

const MOD = isMacOS() ? "⌘" : "Ctrl";
const RETURN = isMacOS() ? "Return" : "Enter";
const SHIFT = isMacOS() ? <ArrowBigUp aria-label="Shift" className="size-3" /> : "Shift";
/** How long the green line shows before the window goes */
const SAVED_MS = 900;
/** The text of a note is only read after a short pause in typing */
const NOTE_MS = 150;
const DESTINATION_KEYS: Record<string, Destination> = { Digit1: "task", Digit2: "page", Digit3: "shelf" };

interface NewFile {
  name: string;
  store: () => Promise<StoredFile>;
}

type Phase =
  | { kind: "writing" }
  | { kind: "saving" }
  | { kind: "saved"; saved: Saved }
  /** `saved` when it is saved, but could not be undone */
  | { kind: "failed"; text: string; retry: () => void; saved?: Saved };
const WRITING: Phase = { kind: "writing" };

/** The page of the Quick add window, which is hidden instead of closed. */
export function QuickAddPage() {
  const [draft, setDraft] = useState(loadDraft);
  const [noteOpen, setNoteOpen] = useState(draft.note !== null);
  /** A new number starts the field and the note from nothing */
  const [session, setSession] = useState(0);
  const [phase, setPhase] = useState<Phase>(WRITING);
  const [expanded, setExpanded] = useState(false);
  const [age, setAge] = useState<string | null>(null);
  const [offerTidy, setOfferTidy] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [inNote, setInNote] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [adding, setAdding] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { projects, reload } = useQuickProjects();
  const { body, foot, fit, room } = useWindowFit(expanded);

  const line = useRef<QuickLineHandle>(null);
  const note = useRef<NoteHandle>(null);
  const goesTo = useRef<GoesToHandle>(null);
  /** The draft of this moment, for what runs between two renders */
  const latest = useRef(draft);
  const phaseNow = useRef(phase);
  const visible = useRef(false);
  const wasHeld = useRef(false);
  /** Return was pressed while a file was still copied */
  const saveOnceAdded = useRef(false);
  const readNote = useRef<(() => string) | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const { meaning, parsed } = useMemo(() => readDraft(draft, projects), [draft, projects]);
  const isEmpty = isEmptyDraft(draft);

  const go = (next: Phase) => {
    phaseNow.current = next;
    setPhase(next);
  };
  const isWriting = () => phaseNow.current.kind === "writing" || phaseNow.current.kind === "failed";

  const change = (patch: Partial<Draft>) => {
    const next: Draft = { ...latest.current, ...patch, editedAt: new Date().toISOString() };
    if (!patch.source && isEmptyDraft(next)) next.source = "typed";
    latest.current = next;
    setDraft(next);
    setAge(null);
    if (phaseNow.current.kind === "failed") go(WRITING);
    try {
      storeDraft(next);
    } catch (err) {
      toastError("Couldn't keep a copy of this draft", err);
    }
  };

  const flushNote = () => {
    clearTimeout(noteTimer.current);
    const read = readNote.current;
    readNote.current = null;
    if (read) change({ note: read() });
  };

  const focusBack = () => {
    const text = inNote && body.current?.querySelector<HTMLElement>("[data-note-scroll] [contenteditable=true]");
    // Its own `focus` would move the cursor to the end
    if (text) text.focus();
    else line.current?.focus();
  };

  const startNew = () => {
    clearTimeout(noteTimer.current);
    clearTimeout(leaveTimer.current);
    readNote.current = null;
    latest.current = newDraft();
    setDraft(latest.current);
    storeDraft(latest.current);
    setNoteOpen(false);
    setInNote(false);
    setExpanded(false);
    setAge(null);
    setOfferTidy(false);
    setSession((n) => n + 1);
    go(WRITING);
  };

  const hide = () => {
    flushNote();
    quickAddWindow.hide().catch((err) => {
      toastError("Couldn't hide Quick add", err);
      if (phaseNow.current.kind === "saved") startNew();
    });
  };

  // ── Saving ──────────────────────────────────────────────────────────

  const leaveSoon = () => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(hide, SAVED_MS);
  };

  const save = async () => {
    // The second of two quick Returns
    if (!isWriting()) return;
    if (adding > 0) {
      saveOnceAdded.current = true;
      return;
    }
    flushNote();
    const saving = latest.current;
    if (isEmptyDraft(saving)) return;
    const { meaning: means } = readDraft(saving, projects);
    // Never somewhere else than what was chosen
    if (saving.destination === "page" && !means.projectId) {
      goesTo.current?.choose("page");
      return;
    }
    go({ kind: "saving" });
    try {
      const saved = await saveDraft(saving, means);
      storeDraft(newDraft());
      if (!visible.current) return startNew();
      go({ kind: "saved", saved });
      leaveSoon();
    } catch (err) {
      console.error("Couldn't save from Quick add:", err);
      go({ kind: "failed", text: `Couldn't save it. ${errorText(err)}`, retry: () => void save() });
      focusBack();
    }
  };

  const undo = async (saved: Saved) => {
    clearTimeout(leaveTimer.current);
    go({ kind: "saving" });
    try {
      await saved.undo();
      storeDraft(latest.current);
      go(WRITING);
    } catch (err) {
      go({ kind: "failed", text: `Couldn't undo it. ${errorText(err)}`, retry: () => void undo(saved), saved });
    }
    focusBack();
  };

  // ── Files, links, and text from elsewhere ───────────────────────────

  const addFiles = async (sources: NewFile[], source: Draft["source"]) => {
    const from = isEmptyDraft(latest.current) ? { source } : {};
    const failed: NewFile[] = [];
    let reason = "";
    const stored: StoredFile[] = [];
    setAdding((n) => n + sources.length);
    for (const item of sources) {
      try {
        stored.push(await item.store());
      } catch (err) {
        console.error(`Couldn't add ${item.name}:`, err);
        failed.push(item);
        reason = errorText(err);
      }
      setAdding((n) => n - 1);
    }
    if (stored.length > 0) {
      if (inNote && note.current) note.current.insertFiles(stored);
      else change({ ...from, files: [...latest.current.files, ...stored] });
    }
    if (failed.length > 0) {
      const what = failed.length === 1 ? failed[0].name : `${failed.length} files`;
      go({
        kind: "failed",
        text: `Couldn't add ${what}. ${reason}`,
        retry: () => {
          go(WRITING);
          void addFiles(failed, source);
        },
      });
    }
  };

  /** More than one line becomes a title and a note */
  const addText = (text: string, source: Draft["source"], at?: { start: number; end: number }) => {
    if (!text.trim()) return;
    flushNote();
    const { line: old, note: oldNote } = latest.current;
    const from = isEmptyDraft(latest.current) ? { source } : {};
    const pasted = splitPasted(text);
    const before = old.slice(0, at?.start ?? old.length);
    const gap = !at && before && !before.endsWith(" ") ? " " : "";
    const newLine = before + gap + pasted.title + old.slice(at?.end ?? old.length);
    if (pasted.note === null) {
      change({ ...from, line: newLine });
      line.current?.focus();
      return;
    }
    const joined = joinNotes(oldNote, pasted.note);
    change({ ...from, line: newLine, note: joined });
    note.current?.set(joined);
    note.current?.focus("end");
    setNoteOpen(true);
    setOfferTidy(true);
  };

  const onPaste = (e: ClipboardEvent) => {
    const target = e.target as HTMLElement;
    // The note and the pickers paste for themselves
    if (!e.clipboardData || !isWriting() || (target !== document.body && !line.current?.hasFocus())) return;
    const text = e.clipboardData.getData("text/plain");
    const files = [...e.clipboardData.files];
    // Office apps add a picture of the text, and Finder the names of the files
    const isOnlyFiles = text.split("\n").every((row) => !row.trim() || files.some((f) => f.name === row.trim()));
    if (files.length > 0 && isOnlyFiles) {
      e.preventDefault();
      void addFiles(
        files.map((file) => {
          const name = pastedName(file);
          return { name, store: () => storeBlob(name, file) };
        }),
        "pasted",
      );
      return;
    }
    if (/[\r\n]/.test(text)) {
      e.preventDefault();
      const field = target instanceof HTMLInputElement ? target : null;
      const end = latest.current.line.length;
      addText(text, "pasted", { start: field?.selectionStart ?? end, end: field?.selectionEnd ?? end });
    } else if (text && isEmptyDraft(latest.current)) {
      // The field takes it, and undoes it too
      change({ source: "pasted" });
    }
  };

  const onDrop = async (paths: string[]) => {
    if (!isWriting()) return;
    try {
      if (paths.length > 0) {
        const files = paths.map((path) => ({ name: path.split(/[\\/]/).pop() ?? path, store: () => storePath(path) }));
        await addFiles(files, "dropped");
      } else addText((await quickAddWindow.droppedText()) ?? "", "dropped");
    } catch (err) {
      toastError("Couldn't add what you dropped", err);
    }
  };

  // ── Keys that work everywhere in the window ─────────────────────────

  const onKeyDownFirst = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229 || !isModKey(e) || e.altKey || e.shiftKey) return;
    const now = phaseNow.current;
    const to = DESTINATION_KEYS[e.code];
    if (e.key === "Enter") {
      if (!e.repeat) void save();
    } else if (to) {
      if (!e.repeat && isWriting()) goesTo.current?.choose(to);
    } else if (e.code === "KeyZ" && now.kind === "saved") {
      if (!e.repeat) void undo(now.saved);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onKeyDownLast = (e: KeyboardEvent) => {
    // What is open closes first
    if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) hide();
  };

  const onShown = () => {
    visible.current = true;
    reload();
    useSettingsStore.getState().loadSettings().catch((err) => console.error("Couldn't load the settings:", err));
    setAge(draftAge(latest.current));
    fit(true);
    // A new opening starts without it
    if (wasHeld.current) void quickAddWindow.hold(true);
    if (document.activeElement === document.body) line.current?.focus();
  };

  const onHidden = () => {
    visible.current = false;
    flushNote();
    const now = phaseNow.current;
    const isDone = now.kind === "saved" || (now.kind === "failed" && now.saved);
    if (isDone || (now.kind !== "saving" && adding === 0 && isEmptyDraft(latest.current))) startNew();
  };

  const act = { onPaste, onDrop, onKeyDownFirst, onKeyDownLast, onShown, onHidden };
  const acts = useRef(act);
  useLayoutEffect(() => {
    acts.current = act;
  });

  useEffect(() => {
    loadEditor().catch((err) => console.error("Couldn't load the note editor:", err));
    // Something of the page itself is moved, such as a selected word
    let isOwn = false;
    const listeners = [
      listen("quick-add-shown", () => acts.current.onShown()),
      listen("quick-add-hidden", () => acts.current.onHidden()),
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (isOwn) return;
        if (payload.type === "enter") setDragging(true);
        else if (payload.type === "leave") setDragging(false);
        else if (payload.type === "drop") {
          const added = acts.current.onDrop(payload.paths);
          // Files say themselves that they are being added
          if (payload.paths.length > 0) setDragging(false);
          else void added.then(() => setDragging(false));
        }
      }),
    ];
    const onDragStart = () => (isOwn = true);
    const onDragEnd = () => (isOwn = false);
    const paste = (e: ClipboardEvent) => acts.current.onPaste(e);
    const first = (e: KeyboardEvent) => acts.current.onKeyDownFirst(e);
    const last = (e: KeyboardEvent) => acts.current.onKeyDownLast(e);
    window.addEventListener("dragstart", onDragStart);
    window.addEventListener("dragend", onDragEnd);
    window.addEventListener("paste", paste, true);
    window.addEventListener("keydown", first, true);
    window.addEventListener("keydown", last);
    return () => {
      for (const listener of listeners) listener.then((stop) => stop()).catch(() => {});
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("dragend", onDragEnd);
      window.removeEventListener("paste", paste, true);
      window.removeEventListener("keydown", first, true);
      window.removeEventListener("keydown", last);
    };
  }, []);

  // A menu, a drag, or a file on its way must not end because the keyboard went elsewhere
  const isBusy = dragging || adding > 0;
  const held = isBusy || pickerOpen || menuOpen || phase.kind === "saving";
  useLayoutEffect(() => {
    if (held === wasHeld.current) return;
    wasHeld.current = held;
    quickAddWindow.hold(held).catch((err) => console.error("Couldn't hold Quick add open:", err));
  }, [held]);
  const wasBusy = useRef(false);
  useEffect(() => {
    const isDone = wasBusy.current && !isBusy;
    wasBusy.current = isBusy;
    if (!isDone) return;
    focusBack();
    if (saveOnceAdded.current && phase.kind === "writing") void save();
    saveOnceAdded.current = false;
  });

  const isLocked = phase.kind === "saving" || phase.kind === "saved";
  const showTips = isEmpty && !noteOpen && !dragging;

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-card text-foreground">
      <div ref={body} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className="shrink-0"
          // Not its buttons, which give the focus back
          onFocus={(e) => e.target instanceof HTMLInputElement && setInNote(false)}
        >
          <QuickLine
            key={session}
            ref={line}
            draft={draft}
            onDraft={change}
            projects={projects}
            autoFocus
            readOnly={isLocked}
            placeholder="Add a task, or paste anything"
            label="Title"
            onEnter={() => void save()}
            onShiftEnter={() => {
              if (noteOpen) note.current?.focus();
              else setNoteOpen(true);
            }}
            onList={setListOpen}
            onRoom={(height) => {
              setPickerOpen(height !== null);
              return room("chip", height);
            }}
            className="h-14 px-5"
            chipsClassName="pr-5 pb-3 pl-[52px]"
            lead={<Plus aria-hidden className="size-5 shrink-0 text-primary" />}
            trail={
              <>
                {noteOpen && (
                  <button
                    type="button"
                    aria-label={expanded ? "Make the window smaller" : "Make the window bigger"}
                    onClick={() => {
                      setExpanded(!expanded);
                      focusBack();
                    }}
                    className="grid size-7 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                  </button>
                )}
                <button type="button" tabIndex={-1} aria-label="Hide" onClick={hide} className="shrink-0 rounded-md">
                  <Keys keys={["Esc"]} />
                </button>
              </>
            }
          />
        </div>

        {showTips && (
          <p className="flex shrink-0 items-center gap-5 pr-5 pb-4 pl-[52px] text-xs text-ink-2">
            <Hint keys={["@"]}>project</Hint>
            <Hint keys={["!"]}>priority</Hint>
            <Hint keys={[MOD, "V"]}>picture, file, or link</Hint>
          </p>
        )}

        {age && !isEmpty && (
          <div className="flex h-10 shrink-0 items-center gap-2.5 bg-well px-5 text-xs text-ink-2">
            <History className="size-3.5 shrink-0" />
            <span className="ml-1.5 flex-1">{age}</span>
            <button
              type="button"
              onClick={() => {
                const { files, note: old } = latest.current;
                startNew();
                forgetFiles([...files.map((f) => f.id), ...fileIdsIn(old)]);
              }}
              className="rounded-md font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Start new
            </button>
          </div>
        )}

        {dragging && (
          <div className="shrink-0 px-4 pb-4">
            <div className="flex h-[138px] flex-col items-center justify-center rounded-2xl border-[1.5px] border-dashed border-primary bg-blue-soft">
              <Plate icon={Download} size="lg" className="mb-2 bg-card" />
              <p className="font-display text-[15px] font-semibold">Drop it here</p>
              <p className="mt-1 text-xs text-ink-2">Pictures, files, links, and text</p>
            </div>
          </div>
        )}

        {!dragging && (draft.files.length > 0 || adding > 0) && (
          <div className="shrink-0 pr-5 pb-3.5 pl-[46px]">
            <FileCards
              files={draft.files}
              adding={adding}
              onRemove={(file) => {
                change({ files: latest.current.files.filter((f) => f.id !== file.id) });
                forgetFiles([file.id]);
                focusBack();
              }}
            />
          </div>
        )}

        {noteOpen && (
          <div
            // The editor stays, so nothing in it is lost
            hidden={dragging}
            inert={isLocked}
            onFocus={() => setInNote(true)}
            onKeyDownCapture={(e) => {
              if (e.key !== "Backspace" || e.nativeEvent.isComposing || !note.current) return;
              if (!isEmptyNote(note.current.get())) return;
              const first = e.currentTarget.querySelector("[data-node-type=blockOuter]");
              if (!first?.contains(document.getSelection()?.anchorNode ?? null)) return;
              e.preventDefault();
              e.stopPropagation();
              clearTimeout(noteTimer.current);
              readNote.current = null;
              change({ note: null });
              setNoteOpen(false);
              setOfferTidy(false);
              setExpanded(false);
              line.current?.focus("end");
            }}
            className="flex min-h-24 flex-1 flex-col"
          >
            <Suspense fallback={null}>
              <NoteEditor
                key={session}
                ref={note}
                note={draft.note}
                onChange={(getNote) => {
                  readNote.current = getNote;
                  clearTimeout(noteTimer.current);
                  noteTimer.current = setTimeout(flushNote, NOTE_MS);
                }}
                files={draft.files}
                onFiles={(files) => change({ files })}
                tidy={{
                  title: meaning.title,
                  onTitle: (title) => change({ line: [title, ...parsed.tokens.map((t) => t.text)].join(" ") }),
                  offer: offerTidy,
                  onOfferDone: () => setOfferTidy(false),
                }}
                onRoom={(height) => {
                  setMenuOpen(height !== null);
                  void room("note", height);
                }}
                onLeaveUp={() => line.current?.focus("end")}
                autoFocus
                textClassName="pl-[52px] pr-5 py-2"
                barClassName="pl-[43px] pr-4"
                className="min-h-0 flex-1"
              />
            </Suspense>
          </div>
        )}
      </div>

      <div ref={foot} className="shrink-0">
        {phase.kind === "saved" ? (
          <div
            // Time to reach the button
            onPointerEnter={() => clearTimeout(leaveTimer.current)}
            onPointerLeave={leaveSoon}
            className="flex h-12 items-center gap-2.5 bg-success-soft px-5 text-xs font-medium text-success-ink"
          >
            <CircleCheck className="motion-mark size-4 shrink-0 fill-success-ink text-success-soft" />
            <span role="status" className="min-w-0 flex-1 truncate">{phase.saved.text}</span>
            <button
              type="button"
              onClick={() => void undo(phase.saved)}
              className="flex shrink-0 items-center gap-2 rounded-md font-semibold text-blue-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Undo
              <Keys keys={[MOD, "Z"]} className="[&_kbd]:bg-transparent" />
            </button>
          </div>
        ) : phase.kind === "failed" ? (
          <div className="flex min-h-12 items-center gap-2.5 bg-danger-soft px-5 py-2 text-xs font-medium text-danger-ink">
            <CircleAlert className="size-4 shrink-0" />
            <span role="alert" className="min-w-0 flex-1">{phase.text}</span>
            <button
              type="button"
              onClick={phase.retry}
              className="shrink-0 rounded-md font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Try again
            </button>
          </div>
        ) : listOpen ? (
          <div className="flex h-12 items-center gap-4 bg-well px-5 text-xs text-ink-2">
            <Hint keys={["↑", "↓"]}>move</Hint>
            <Hint keys={[RETURN]}>choose</Hint>
            <span className="flex-1" />
            <Hint keys={["Esc"]}>keep as text</Hint>
          </div>
        ) : (
          <div className="flex h-12 items-center gap-2.5 bg-well px-5 text-xs text-ink-2">
            <span className="shrink-0">Goes to</span>
            <GoesTo
              ref={goesTo}
              draft={draft}
              meaning={meaning}
              projects={projects}
              onChange={change}
              onRoom={(height) => room("foot", height)}
              onOpen={setMenuOpen}
              onDone={focusBack}
            />
            <span className="flex-1" />
            {phase.kind === "saving" ? (
              <span role="status" className="flex animate-[ov-fade-in_160ms_300ms_both] items-center gap-2">
                <Spinner className="size-3.5 text-primary" />
                Saving
              </span>
            ) : (
              <span className="flex shrink-0 items-center gap-4">
                {inNote ? (
                  <Hint keys={[RETURN]}>new line</Hint>
                ) : (
                  !isEmpty && !noteOpen && (
                    <HintButton onClick={() => setNoteOpen(true)}>
                      <Hint keys={[SHIFT, RETURN]}>write more</Hint>
                    </HintButton>
                  )
                )}
                <HintButton onClick={() => void save()}>
                  <Hint keys={inNote ? [MOD, RETURN] : [RETURN]}>add</Hint>
                </HintButton>
              </span>
            )}
          </div>
        )}
      </div>
      <Toaster position="center" />
    </main>
  );
}

/** A pasted picture has no name of its own */
function pastedName(file: File): string {
  if (!/^image\.\w+$/.test(file.name)) return file.name;
  const now = new Date();
  const time = [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, "0")).join(".");
  return file.name.replace("image", `Picture ${time}`);
}

function Hint({ keys, children }: { keys: ReactNode[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <span className="flex gap-1">
        {keys.map((key, i) => (
          <kbd
            key={i}
            className="grid h-5 min-w-5 place-items-center rounded-[6px] bg-track px-1.5 font-sans text-[11px] leading-none font-semibold text-ink-2"
          >
            {key}
          </kbd>
        ))}
      </span>
      {children}
    </span>
  );
}

function HintButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}
