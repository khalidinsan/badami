import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { v4 as uuidv4 } from "uuid";
import { dayLabel } from "@/components/tasks/taskDisplay";
import * as pageQueries from "@/db/queries/pages";
import { getProjectById } from "@/db/queries/projects";
import { createReminder } from "@/db/queries/reminders";
import * as shelfQueries from "@/db/queries/shelf";
import type { ShelfItem } from "@/db/queries/shelf";
import * as taskQueries from "@/db/queries/tasks";
import { pageContentKey, replaceContent } from "@/lib/contentDrafts";
import { emitDataChanged } from "@/lib/dataEvents";
import { deletePage } from "@/lib/projectPages";
import { isPicture, storedFilePath, storedFileUrl, type StoredFile } from "@/lib/storedFiles";
import { discardTaskEdits } from "@/lib/taskActions";
import { forgetFiles, keepFiles } from "./forgetFiles";
import {
  fileIdsIn,
  inlineText,
  isBlankBlock,
  noteText,
  readNote,
  textBlock,
  type NoteBlock,
  type NoteInline,
} from "./note";
import { parseLine } from "./parse";
import type { Destination, Draft, Meaning } from "./types";

export interface Saved {
  kind: Destination | "removed";
  /** "Added to Tasks for tomorrow 09:00" */
  text: string;
  detail?: string;
  /** For `openTarget` */
  path: string | null;
  /** Takes back exactly what was made. Can be called again when it fails. */
  undo: () => Promise<void>;
}

/** What is saved, whether it comes from the window or from the Shelf */
interface Thing {
  title: string;
  note: string | null;
  url: string | null;
  files: StoredFile[];
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const allFileIds = ({ files, note }: Pick<Thing, "files" | "note">) => [
  ...new Set([...files.map((file) => file.id), ...fileIdsIn(note)]),
];

/** Runs each step once, also when it is called again after a failure or a second click. */
function undoOnce(...steps: (() => Promise<unknown> | void)[]) {
  let running: Promise<void> | undefined;
  return () =>
    (running ??= (async () => {
      while (steps.length > 0) {
        await steps[0]();
        steps.shift();
      }
    })().catch((err) => {
      running = undefined;
      throw err;
    }));
}

// ── What goes into the text ─────────────────────────────────────────

/** A line that is nothing but a web address */
function addressIn(line: string): string | null {
  if (!/^(https?:\/\/|www\.)\S+$/i.test(line)) return null;
  return /^www\./i.test(line) ? `https://${line}` : line;
}

async function fileBlock(file: StoredFile): Promise<NoteBlock> {
  if (isPicture(file)) return { type: "image", props: { name: file.name, url: storedFileUrl(file) } };
  const path = (await storedFilePath(file.id)) ?? "";
  return {
    type: "paragraph",
    content: [{ type: "fileMention", props: { name: file.name, path, kind: "file" } }],
  };
}

/** The note, then the link and the files that it doesn't show yet */
async function blocksOf({ note, url, files }: Thing): Promise<NoteBlock[]> {
  const blocks = readNote(note);
  while (blocks.length > 0 && isBlankBlock(blocks[blocks.length - 1])) blocks.pop();
  if (url && !note?.includes(JSON.stringify(url))) {
    const content: NoteInline[] = [
      { type: "link", href: url, content: [{ type: "text", text: url, styles: {} }] },
    ];
    blocks.unshift({ type: "paragraph", content });
  }
  const shown = fileIdsIn(note);
  for (const file of files) {
    if (!shown.includes(file.id)) blocks.push(await fileBlock(file));
  }
  return blocks;
}

const save = (blocks: NoteBlock[]) => (blocks.length > 0 ? JSON.stringify(blocks) : null);

interface Step {
  title: string;
  done: boolean;
  content: string | null;
}

/** Takes the checklist out of the text. Items below an item become steps of their own. */
function takeSteps(blocks: NoteBlock[]): { steps: Step[]; rest: NoteBlock[] } {
  const steps: Step[] = [];
  const take = (siblings: NoteBlock[]): NoteBlock[] =>
    siblings.flatMap((block) => {
      const title = block.type === "checkListItem" ? oneLine(inlineText(block.content)) : "";
      const step: Step | null = title ? { title, done: !!block.props?.checked, content: null } : null;
      if (step) steps.push(step);
      const children = take(block.children ?? []);
      if (block.type !== "checkListItem") return [{ ...block, children }];
      if (!step) return children;
      // A title is plain text, so a link or file in it is kept in the notes of the step
      const isPlain = !Array.isArray(block.content) || block.content.every((item) => item.type === "text");
      step.content = save([
        ...(isPlain ? [] : [{ type: "paragraph", content: block.content }]),
        ...children,
      ]);
      return [];
    });
  const rest = take(blocks);
  while (rest.length > 0 && isBlankBlock(rest[rest.length - 1])) rest.pop();
  return { steps, rest };
}

// ── Making things ───────────────────────────────────────────────────

/** A name for something without one: the start of its note, or its first file */
function titleOf({ title, note, url, files }: Thing): string {
  const name = oneLine(title) || noteText(note).split("\n")[0] || url || files[0]?.name;
  if (!name) throw new Error("There is nothing to save yet.");
  return name.length > 200 ? `${name.slice(0, 199).trimEnd()}…` : name;
}

async function findProject(id: string) {
  const project = await getProjectById(id);
  if (!project) throw new Error("This project no longer exists.");
  return project;
}

/** Everything but the event. When a part fails, nothing of it stays. */
async function makeTask(thing: Thing, meaning: Meaning): Promise<{ id: string; saved: Omit<Saved, "undo"> }> {
  const title = titleOf(thing);
  const project = meaning.projectId ? await findProject(meaning.projectId) : null;
  const { steps, rest } = takeSteps(await blocksOf(thing));
  const time = meaning.date ? meaning.time : null;
  const remindAt = time ? dayjs(`${meaning.date}T${time}`) : null;
  const id = uuidv4();
  const project_id = meaning.projectId;
  try {
    await taskQueries.createTask({
      id,
      title,
      project_id,
      content: save(rest),
      priority: meaning.priority ?? undefined,
      due_date: meaning.date,
      due_time: time,
      recurrence_rule: meaning.repeat,
    });
    const done: string[] = [];
    for (const step of steps) {
      const { title, content } = step;
      const { id: stepId } = await taskQueries.createTask({ title, content, project_id, parent_id: id, depth: 1 });
      if (step.done) done.push(stepId);
    }
    if (done.length > 0) await taskQueries.setStatus(done, "done");
    // One for a time that is over would ring at once
    if (remindAt?.isAfter(dayjs())) {
      await createReminder({ task_id: id, remind_at: remindAt.toISOString() });
    }
  } catch (err) {
    await taskQueries.deleteTask(id).catch((e) => console.error("Couldn't remove a half made task", e));
    throw err;
  }

  const day = meaning.date && dayLabel(meaning.date).replace(/^[TY]/, (first) => first.toLowerCase());
  const facts = [
    project && `in ${project.name}`,
    steps.length > 0 && `with ${steps.length} step${steps.length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return {
    id,
    saved: {
      kind: "task",
      text: ["Added to Tasks", day && `for ${day}`, time].filter(Boolean).join(" "),
      detail: [`“${title}”`, ...facts].join(" "),
      path: `/tasks?selected=${id}`,
    },
  };
}

async function removeTask(id: string) {
  discardTaskEdits(id);
  await taskQueries.deleteTask(id);
  emitDataChanged("tasks", id);
}

async function makePage(thing: Thing, projectId: string) {
  const project = await findProject(projectId);
  const page = await pageQueries.createPage({
    project_id: projectId,
    title: titleOf(thing),
    content: save(await blocksOf(thing)),
  });
  const saved: Omit<Saved, "undo"> = {
    kind: "page",
    text: `Saved to ${project.name}`,
    detail: `New page “${page.title}”`,
    path: `/projects/${projectId}/pages/${page.id}`,
  };
  return { page, saved };
}

const withNewIds = (blocks: NoteBlock[]): NoteBlock[] =>
  blocks.map((block) => ({ ...block, id: uuidv4(), children: withNewIds(block.children ?? []) }));

const without = (ids: Set<string>, blocks: NoteBlock[]): NoteBlock[] =>
  blocks
    .filter((block) => !ids.has(block.id ?? ""))
    .map((block) => ({ ...block, children: without(ids, block.children ?? []) }));

const idsOf = (blocks: NoteBlock[]): string[] =>
  blocks.flatMap((block) => [block.id!, ...idsOf(block.children ?? [])]);

/** Adds it at the end of a page, which can be open in an editor. */
async function appendToPage(thing: Thing, projectId: string, pageId: string) {
  const project = await findProject(projectId);
  const read = async () => {
    const page = await pageQueries.getPageById(pageId);
    if (!page) throw new Error("This page no longer exists.");
    return page;
  };
  const { title: pageTitle } = await read();
  const blocks = await blocksOf(thing);
  const title = titleOf(thing);
  // The name of a link or file is in the text already
  if (title !== thing.url && !(blocks.length === 1 && thing.files[0]?.name === title)) {
    blocks.unshift({ ...textBlock(title), type: "heading", props: { level: 2 } });
  }
  const added = withNewIds(blocks);
  const target = {
    key: pageContentKey(pageId),
    read: async () => (await read()).content,
    write: (from: string | null, to: string | null) => pageQueries.replacePageContent(pageId, from, to),
  };
  const { before, after } = await replaceContent(target, (content) =>
    JSON.stringify([...readNote(content), ...added]),
  );
  const remove = async () => {
    if (!(await pageQueries.getPageById(pageId))) return;
    const ids = new Set(idsOf(added));
    await replaceContent(target, (content) =>
      content === after ? before : save(without(ids, readNote(content))),
    );
  };
  const saved: Omit<Saved, "undo"> = {
    kind: "page",
    text: `Saved to ${project.name}`,
    detail: `At the end of “${pageTitle}”`,
    path: `/projects/${projectId}/pages/${pageId}`,
  };
  return { saved, remove };
}

// ── From the window ─────────────────────────────────────────────────

/** The whole line but the name of the project, so a day that a page can't have is not lost. */
async function pageTitle({ line, ignored }: Draft, projectId: string): Promise<string> {
  const { id, name } = await findProject(projectId);
  const { tokens } = parseLine(line, { projects: [{ id, name }], ignored });
  const token = tokens.find(({ kind }) => kind === "project");
  return token ? line.slice(0, token.start) + line.slice(token.end) : line;
}

export async function saveDraft(draft: Draft, meaning: Meaning): Promise<Saved> {
  const line = oneLine(draft.line);
  const { note, files } = draft;
  const hasOtherName = files.length > 0 || !!noteText(note);
  const title = meaning.title || (hasOtherName ? "" : line);
  const thing: Thing = { title, note, url: addressIn(line), files };
  const forget = () => forgetFiles(allFileIds(thing));

  if (meaning.destination === "task") {
    const { id, saved } = await makeTask(thing, meaning);
    emitDataChanged("tasks", id);
    return { ...saved, undo: undoOnce(() => removeTask(id), forget) };
  }

  if (meaning.destination === "page") {
    const { projectId } = meaning;
    if (!projectId) throw new Error("Choose a project for the page first.");
    const { page, saved } = await makePage({ ...thing, title: await pageTitle(draft, projectId) }, projectId);
    emitDataChanged("pages", page.id);
    return { ...saved, undo: undoOnce(() => deletePage(page), forget) };
  }

  const item = await shelfQueries.createShelfItem({
    // The whole line, so "Make a task" can read the day in it later
    title: titleOf({ ...thing, title: line }),
    content: save(await blocksOf({ ...thing, url: null, files: [] })),
    url: thing.url,
    files,
    source: draft.source,
  });
  emitDataChanged("shelf", item.id);
  if (item.url) void nameLink(item, item.url);
  const undo = async () => {
    await shelfQueries.deleteShelfItem(item.id);
    emitDataChanged("shelf", item.id);
  };
  return {
    kind: "shelf",
    text: "Saved to the Shelf",
    detail: `“${item.title}”`,
    path: "/shelf",
    undo: undoOnce(undo, forget),
  };
}

/** Gives a link the title of its page, when that can be read and the user has not named it. */
async function nameLink({ id, title }: ShelfItem, url: string) {
  try {
    const name = await invoke<string | null>("link_title", { url });
    if (!name) return;
    const item = (await shelfQueries.getShelfItems()).find((i) => i.id === id);
    if (item?.title !== title) return;
    await shelfQueries.updateShelfItem(id, { title: name });
    emitDataChanged("shelf", id);
  } catch (err) {
    console.error("Couldn't name the link", err);
  }
}

// ── From the Shelf ──────────────────────────────────────────────────

/** As it is now: another window or computer can have changed or sorted it. */
async function currentItem(id: string): Promise<ShelfItem> {
  const item = (await shelfQueries.getShelfItems()).find((i) => i.id === id);
  if (!item) throw new Error("This is no longer on the Shelf.");
  return item;
}

const thingOf = ({ title, content, url, files }: ShelfItem): Thing => ({ title, note: content, url, files });

/** Takes it off the Shelf. When that fails, what was made from it goes away too. */
async function takeOff(item: ShelfItem, removeMade: () => Promise<unknown>) {
  try {
    await shelfQueries.deleteShelfItem(item.id);
  } catch (err) {
    await removeMade().catch((e) => console.error("Couldn't take back what was made", e));
    throw err;
  }
  emitDataChanged("shelf", item.id);
}

const putBack = (item: ShelfItem) => async () => {
  await shelfQueries.restoreShelfItem(item);
  emitDataChanged("shelf", item.id);
};

export async function shelfToTask({ id: itemId }: ShelfItem, meaning: Meaning): Promise<Saved> {
  const item = await currentItem(itemId);
  const { id, saved } = await makeTask({ ...thingOf(item), title: meaning.title || item.title }, meaning);
  await takeOff(item, () => taskQueries.deleteTask(id));
  emitDataChanged("tasks", id);
  return { ...saved, undo: undoOnce(putBack(item), () => removeTask(id)) };
}

/** A new page, or the end of one that is there */
export async function shelfToPage(
  { id: itemId }: ShelfItem,
  { projectId, pageId }: { projectId: string; pageId: string | null },
): Promise<Saved> {
  const item = await currentItem(itemId);
  if (!pageId) {
    const { page, saved } = await makePage(thingOf(item), projectId);
    await takeOff(item, () => pageQueries.deletePage(page.id));
    emitDataChanged("pages", page.id);
    return { ...saved, undo: undoOnce(putBack(item), () => deletePage(page)) };
  }
  const { saved, remove } = await appendToPage(thingOf(item), projectId, pageId);
  await takeOff(item, remove);
  emitDataChanged("pages", pageId);
  const undo = async () => {
    await remove();
    emitDataChanged("pages", pageId);
  };
  return { ...saved, undo: undoOnce(putBack(item), undo) };
}

export async function removeFromShelf({ id }: ShelfItem): Promise<Saved> {
  const item = await currentItem(id);
  await shelfQueries.deleteShelfItem(id);
  const files = allFileIds(thingOf(item));
  forgetFiles(files);
  emitDataChanged("shelf", id);
  return {
    kind: "removed",
    text: `Deleted ${item.title}`,
    detail: files.length === 0 ? undefined : files.length === 1 ? "Its file goes too" : "Its files go too",
    path: null,
    undo: undoOnce(() => keepFiles(files), putBack(item)),
  };
}
