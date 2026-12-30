import { isProjectImage } from "@/components/projects/projectImage";
import { PROJECT_COLORS, PROJECT_ICONS } from "@/components/projects/projectLook";
import { PAGE_CATEGORIES } from "@/components/projects/ProjectPagesContext";
import { describeLoss } from "@/components/projects/confirmDeleteProject";
import { PROJECT_STATUSES } from "@/components/projects/projectStatus";
import * as pageQueries from "@/db/queries/pages";
import * as categoryQueries from "@/db/queries/projectCategories";
import * as projectQueries from "@/db/queries/projects";
import { flushAutosave, hasPendingAutosave } from "@/lib/autosave";
import { pageContentKey, pageTitleKey, projectContentKey, replaceContent } from "@/lib/contentDrafts";
import { emitDataChanged } from "@/lib/dataEvents";
import { changePage, deletePage } from "@/lib/projectPages";
import { useProjectStore } from "@/stores/projectStore";
import type { PageRow, ProjectCategoryRow, ProjectRow } from "@/types/db";
import { appendMarkdown, documentToMarkdown, markdownToDocument, replacePassage } from "./documents";
import { itemUrl } from "./items";
import type { ItemRef, ToolArgs, ToolContext, ToolModule, ToolSpec } from "./types";

const STATUSES = PROJECT_STATUSES.map((s) => s.value);
const PAGE_KINDS = PAGE_CATEGORIES.map((c) => c.value);
const OVERVIEW_PART = 3_000;
const TEXT_PART = 15_000;
const SHORT_DESCRIPTION = 200;

const quote = (text: string) => `"${text || "Untitled"}"`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const projectItem = ({ id, name }: ProjectRow): ItemRef => ({ kind: "project", id, title: name });
const pageItem = ({ id, title }: Pick<PageRow, "id" | "title">): ItemRef => ({
  kind: "page",
  id,
  title: title || "Untitled",
});

// ─── Checking arguments ─────────────────────────────────────────────

const paging = {
  limit: { type: "integer", description: "1 to 200. Default 50." },
  offset: { type: "integer", description: "How many to skip. Default 0." },
};

function pagingOf(args: ToolArgs) {
  const limit = args.limit ?? 50;
  const offset = args.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("limit must be a whole number from 1 to 200.");
  }
  if (!Number.isInteger(offset) || offset < 0) throw new Error("offset must be 0 or more.");
  return { limit, offset };
}

function textOf(name: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} can't be empty.`);
  return value.trim();
}

async function findProject(id: string): Promise<ProjectRow> {
  const project = await projectQueries.getProjectById(id);
  if (!project) throw new Error(`Unknown project: ${id}. Use list_projects to find the id.`);
  return project;
}

async function findPage(id: string): Promise<PageRow> {
  await flushAutosave(pageTitleKey(id));
  const page = await pageQueries.getPageById(id);
  if (!page) throw new Error(`Unknown page: ${id}. Use list_pages to find the id.`);
  return page;
}

async function findCategory(value: string): Promise<ProjectCategoryRow> {
  const categories = await categoryQueries.getProjectCategories();
  const category =
    categories.find((c) => c.id === value) ??
    categories.find((c) => c.name.toLowerCase() === value.trim().toLowerCase());
  if (!category) {
    throw new Error(
      `Unknown category: ${value}. list_projects shows them, and create_project_category adds one.`,
    );
  }
  return category;
}

/** What the user was shown when they agreed */
const approved = new WeakMap<ToolContext, string>();
const approve = (ctx: ToolContext, state: unknown) => approved.set(ctx, JSON.stringify(state));

function checkApproved(ctx: ToolContext, what: string, state: unknown) {
  if (approved.get(ctx) !== JSON.stringify(state)) {
    throw new Error(`Nothing was changed: ${what} changed after the user was asked. Look at it again first.`);
  }
}

/** The new values that differ from the old ones, with those old ones. */
function diff<T extends object>(row: T, fields: Partial<T>) {
  const keys = (Object.keys(fields) as (keyof T)[]).filter((key) => fields[key] !== row[key]);
  if (keys.length === 0) throw new Error("Nothing was changed: it already has these values.");
  const pick = (from: Partial<T>) =>
    Object.fromEntries(keys.map((key) => [key, from[key]])) as Partial<T>;
  return { keys, before: pick(row), after: pick(fields) };
}

function checkUnchanged<T extends object>(what: string, current: T | undefined, after: Partial<T>) {
  if (!current) throw new Error(`Can't undo: ${what} was deleted.`);
  if ((Object.keys(after) as (keyof T)[]).some((key) => current[key] !== after[key])) {
    throw new Error(`Can't undo: ${what} was changed since.`);
  }
}

// ─── What the model gets to see ─────────────────────────────────────

/** Descriptions of old projects are rich text. */
async function describeDescription(description: string | null) {
  return description?.startsWith("[") ? documentToMarkdown(description) : description;
}

function partOf(text: string, offset: number, limit: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) {
    throw new Error(`offset must be from 0 to ${text.length}, the length of the text.`);
  }
  const end = offset + limit;
  return {
    text: text.slice(offset, end),
    length: text.length,
    ...(end < text.length && { next_offset: end }),
  };
}

// ─── Projects ───────────────────────────────────────────────────────

const listProjects: ToolSpec = {
  name: "list_projects",
  description:
    "Find projects. Also returns the project categories, and how many projects have each status. Descriptions may be shortened: get_project has all of it.",
  busy: "Searching projects",
  properties: {
    search: { type: "string", description: "Text in the name or description" },
    status: { type: "string", enum: STATUSES, description: "All statuses when left out" },
    category: { type: "string", description: 'Category id or name, or "none" for projects without one' },
    ...paging,
  },
  run: async (args) => {
    const { limit, offset } = pagingOf(args);
    const [projects, categories] = await Promise.all([
      projectQueries.getProjects(),
      categoryQueries.getProjectCategories(),
    ]);
    const category =
      !args.category || args.category === "none" ? null : (await findCategory(args.category)).id;
    const all = await Promise.all(
      projects.map(async (p) => ({ ...p, description: await describeDescription(p.description) })),
    );
    const search = args.search?.trim().toLowerCase();
    const found = all.filter(
      (p) =>
        (!args.status || p.status === args.status) &&
        (!args.category || (p.category || null) === category) &&
        (!search || `${p.name}\n${p.description ?? ""}`.toLowerCase().includes(search)),
    );
    const next = offset + limit;
    return {
      data: {
        total: found.length,
        projects: found.slice(offset, next).map((p) => ({
          id: p.id,
          link: itemUrl({ kind: "project", id: p.id }),
          name: p.name,
          status: p.status,
          category: categories.find((c) => c.id === p.category)?.name,
          description:
            p.description && p.description.length > SHORT_DESCRIPTION
              ? `${p.description.slice(0, SHORT_DESCRIPTION)}…`
              : (p.description ?? undefined),
        })),
        ...(next < found.length && { next_offset: next }),
        all_by_status: Object.fromEntries(
          STATUSES.map((status) => [status, projects.filter((p) => p.status === status).length]),
        ),
        categories: categories.map(({ id, name }) => ({ id, name })),
      },
    };
  },
};

const getProject: ToolSpec = {
  name: "get_project",
  description:
    "One project: its description, the start of its overview text, its pages, and how many tasks, servers, credentials, and other items are linked to it.",
  busy: "Reading a project",
  properties: { id: { type: "string" } },
  required: ["id"],
  run: async ({ id }) => {
    await flushAutosave(projectContentKey(id));
    const project = await findProject(id);
    const [usage, { pages, total }, categories, overview, description] = await Promise.all([
      projectQueries.getProjectUsage(id),
      pageQueries.searchPages({ projectId: id, limit: 100, offset: 0 }),
      categoryQueries.getProjectCategories(),
      documentToMarkdown(project.content),
      describeDescription(project.description),
    ]);
    const start = partOf(overview, 0, OVERVIEW_PART);
    return {
      data: {
        id,
        link: itemUrl({ kind: "project", id }),
        name: project.name,
        description,
        status: project.status,
        category: categories.find((c) => c.id === project.category)?.name ?? null,
        icon: isProjectImage(project.icon) ? "own picture" : project.icon,
        color: project.color,
        created_at: project.created_at,
        updated_at: project.updated_at,
        overview: {
          ...start,
          ...(start.next_offset && { more: "read_page with project_id and next_offset" }),
        },
        pages: pages.map(({ id, title, category }) => ({
          id,
          link: itemUrl({ kind: "page", id }),
          title,
          category,
        })),
        ...(total > pages.length && { more_pages: `list_pages with offset ${pages.length}` }),
        linked: {
          pages: usage.pages,
          tasks: usage.tasks,
          servers: usage.servers,
          credentials: usage.credentials,
          database_connections: usage.connections,
          api_collections: usage.collections,
          local_sites: usage.sites,
          saved_commands: usage.commands,
        },
      },
    };
  },
};

const FIELD_NAMES: Record<string, string> = { category: "the category", icon: "the icon" };

function describeProjectChange(old: ProjectRow, after: Partial<ProjectRow>): string {
  const name = quote(after.name ?? old.name);
  const keys = Object.keys(after);
  if (keys.length > 1) {
    return `Changed the ${keys.slice(0, -1).join(", ")} and ${keys[keys.length - 1]} of project ${name}`;
  }
  if (after.name) return `Renamed project ${quote(old.name)} to ${name}`;
  if (after.status === "archived") return `Archived project ${name}`;
  if (after.status && old.status === "archived") return `Restored project ${name}`;
  if (after.status) {
    const { label } = PROJECT_STATUSES.find((s) => s.value === after.status)!;
    return `Set project ${name} to ${label.toLowerCase()}`;
  }
  return `Changed ${FIELD_NAMES[keys[0]] ?? `the ${keys[0]}`} of project ${name}`;
}

const saveProject: ToolSpec = {
  name: "save_project",
  description:
    "Create a project, or change one when id is given. Only the passed fields change. Set status to archived to archive it, and to active to restore it. Write the overview text with edit_page.",
  busy: "Saving a project",
  properties: {
    id: { type: "string", description: "The project to change. Leave out to create one." },
    name: { type: "string", description: "Needed for a new project" },
    description: { type: "string", description: "One or two plain sentences. null clears it." },
    icon: { type: "string", enum: Object.keys(PROJECT_ICONS) },
    color: { type: "string", enum: Object.keys(PROJECT_COLORS) },
    category: { type: "string", description: "Id or name of an existing category. null clears it." },
    status: { type: "string", enum: STATUSES },
  },
  run: async (args) => {
    const fields: Partial<ProjectRow> = {};
    if (args.name !== undefined) fields.name = textOf("name", args.name);
    if (args.description !== undefined) fields.description = args.description?.trim() || null;
    if (args.icon) fields.icon = args.icon;
    if (args.color) fields.color = args.color;
    if (args.category !== undefined) {
      fields.category = args.category ? (await findCategory(args.category)).id : null;
    }
    if (args.status) fields.status = args.status;
    const store = useProjectStore.getState();

    if (!args.id) {
      const name = textOf("name", fields.name);
      const created = await store.createProject({ icon: "folder", color: "blue", ...fields, name });
      // New projects are always active at first.
      if (fields.status && fields.status !== "active") {
        await store.updateProject(created.id, { status: fields.status });
      }
      const project = await findProject(created.id);
      return {
        data: { id: project.id, link: itemUrl({ kind: "project", id: project.id }) },
        change: {
          summary: `Created project ${quote(name)}`,
          item: projectItem(project),
          undo: async () => {
            const key = projectContentKey(project.id);
            await flushAutosave(key);
            const usage = await projectQueries.getProjectUsage(project.id);
            checkUnchanged(quote(name), await projectQueries.getProjectById(project.id), {
              updated_at: project.updated_at,
            });
            if (hasPendingAutosave(key) || Object.values(usage).some((n) => n > 0)) {
              throw new Error(`Can't undo: ${quote(name)} is in use now. Delete it instead.`);
            }
            await store.deleteProject(project.id);
          },
        },
      };
    }

    const project = await findProject(args.id);
    const { keys, before, after } = diff(project, fields);
    await store.updateProject(project.id, after as Partial<ProjectRow>);
    return {
      data: { id: project.id, changed: keys },
      change: {
        summary: describeProjectChange(project, after),
        item: projectItem({ ...project, ...after }),
        undo: async () => {
          const what = quote(after.name ?? project.name);
          checkUnchanged(what, await projectQueries.getProjectById(project.id), after);
          if (before.category) await findCategory(before.category);
          await store.updateProject(project.id, before as Partial<ProjectRow>);
        },
      },
    };
  },
};

const deleteProject: ToolSpec = {
  name: "delete_project",
  description:
    "Permanently delete a project with its overview, pages, and saved commands. Linked tasks, servers, and other items stay. The user is asked first. Archiving with save_project keeps everything.",
  busy: "Deleting a project",
  properties: { id: { type: "string" } },
  required: ["id"],
  approval: async ({ id }, ctx) => {
    const { name } = await findProject(id);
    approve(ctx, await projectQueries.getDeletedWithProject(id));
    return {
      title: `Delete project ${quote(name)}?`,
      description: describeLoss(await projectQueries.getProjectUsage(id)),
      confirmLabel: "Delete project",
      destructive: true,
    };
  },
  run: async ({ id }, ctx) => {
    const { name } = await findProject(id);
    const { pages, commands, ...unlinked } = await projectQueries.getProjectUsage(id);
    checkApproved(ctx, quote(name), await projectQueries.getDeletedWithProject(id));
    await useProjectStore.getState().deleteProject(id);
    return {
      data: { deleted: { project: name, pages, saved_commands: commands }, unlinked },
      change: {
        summary: `Deleted project ${quote(name)}${pages > 0 ? ` and ${count(pages, "page")}` : ""}`,
      },
    };
  },
};

// ─── Categories ─────────────────────────────────────────────────────

const projectsIn = async (categoryId: string) =>
  (await projectQueries.getProjects()).filter((p) => p.category === categoryId).map((p) => p.id);

const createCategory: ToolSpec = {
  name: "create_project_category",
  description: "Create a project category. Assign it with save_project.",
  busy: "Creating a category",
  properties: { name: { type: "string" } },
  required: ["name"],
  run: async (args) => {
    const name = textOf("name", args.name);
    // The store checks for duplicates in what it has loaded.
    if (!useProjectStore.getState().loaded) await useProjectStore.getState().loadProjects();
    const { loaded, error, createCategory, deleteCategory } = useProjectStore.getState();
    if (!loaded) throw error;
    const { id } = await createCategory(name);
    return {
      data: { id, name },
      change: {
        summary: `Created project category ${quote(name)}`,
        undo: async () => {
          await findCategory(id);
          if ((await projectsIn(id)).length > 0) {
            throw new Error("Can't undo: projects use this category now. Delete it instead.");
          }
          await deleteCategory(id);
        },
      },
    };
  },
};

const deleteCategory: ToolSpec = {
  name: "delete_project_category",
  description: "Delete a project category. Its projects stay, without a category. The user is asked first.",
  busy: "Deleting a category",
  properties: { category: { type: "string", description: "Category id or name" } },
  required: ["category"],
  approval: async (args, ctx) => {
    const { id, name } = await findCategory(args.category);
    const projects = await projectsIn(id);
    const used = projects.length;
    approve(ctx, [id, projects]);
    return {
      title: `Delete project category ${quote(name)}?`,
      description:
        used === 0
          ? "No project uses it."
          : `${count(used, "project")} will have no category. This can't be undone.`,
      confirmLabel: "Delete category",
      destructive: true,
    };
  },
  run: async (args, ctx) => {
    const { id, name } = await findCategory(args.category);
    checkApproved(ctx, quote(name), [id, await projectsIn(id)]);
    await useProjectStore.getState().deleteCategory(id);
    return {
      data: { deleted: name },
      change: { summary: `Deleted project category ${quote(name)}` },
    };
  },
};

// ─── Pages ──────────────────────────────────────────────────────────

const listPages: ToolSpec = {
  name: "list_pages",
  description: "Find pages by title, in one project or in all of them.",
  busy: "Searching pages",
  properties: {
    project_id: { type: "string", description: "All projects when left out" },
    search: { type: "string", description: "Text in the title" },
    ...paging,
  },
  run: async (args) => {
    const { limit, offset } = pagingOf(args);
    if (args.project_id) await findProject(args.project_id);
    const { pages, total } = await pageQueries.searchPages({
      projectId: args.project_id ?? undefined,
      search: args.search?.trim(),
      limit,
      offset,
    });
    const next = offset + limit;
    return {
      data: {
        total,
        pages: pages.map((page) => ({ ...page, link: itemUrl({ kind: "page", id: page.id }) })),
        ...(next < total && { next_offset: next }),
      },
    };
  },
};

/** A page, or the overview of a project */
interface TextTarget {
  name: string;
  item: ItemRef;
  key: string;
  read: () => Promise<string | null>;
  write: (from: string | null, to: string | null) => Promise<boolean>;
  changed: () => void;
}

const target = {
  page_id: { type: "string", description: "A page" },
  project_id: { type: "string", description: "Instead of page_id: the overview of this project" },
};

async function findText({ page_id, project_id }: ToolArgs): Promise<TextTarget> {
  if (!page_id === !project_id) {
    throw new Error("Pass either page_id, or project_id for the overview of a project.");
  }
  if (page_id) {
    const page = await findPage(page_id);
    return {
      name: `page ${quote(page.title)}`,
      item: pageItem(page),
      key: pageContentKey(page_id),
      read: async () => (await findPage(page_id)).content,
      write: (from, to) => pageQueries.replacePageContent(page_id, from, to),
      changed: () => emitDataChanged("pages", page_id),
    };
  }
  const project = await findProject(project_id);
  return {
    name: `the overview of ${quote(project.name)}`,
    item: projectItem(project),
    key: projectContentKey(project_id),
    read: async () => (await findProject(project_id)).content,
    write: (from, to) => projectQueries.replaceProjectContent(project_id, from, to),
    changed: () => emitDataChanged("projects", project_id),
  };
}

const readPage: ToolSpec = {
  name: "read_page",
  description:
    "Read the text of a page, or of a project's overview, as Markdown. Pasted images show as links that start with embedded:.",
  busy: "Reading a page",
  properties: {
    ...target,
    offset: {
      type: "integer",
      description: `Where to start, in characters. Up to ${TEXT_PART} are returned; next_offset has the rest.`,
    },
  },
  run: async (args) => {
    const text = await findText(args);
    await flushAutosave(text.key);
    const markdown = await documentToMarkdown(await text.read());
    return {
      data: { title: text.item.title, link: itemUrl(text.item), ...partOf(markdown, args.offset ?? 0, TEXT_PART) },
    };
  },
};

const savePage: ToolSpec = {
  name: "save_page",
  description:
    "Create a page in a project, or rename it, change its category, or move it to another project when id is given. Change its text with edit_page.",
  busy: "Saving a page",
  properties: {
    id: { type: "string", description: "The page to change. Leave out to create one." },
    project_id: { type: "string", description: "Project of the new page, or the project to move it to" },
    title: { type: "string", description: "Needed for a new page" },
    category: { type: "string", enum: PAGE_KINDS, description: "Default notes" },
    markdown: {
      type: "string",
      description: "Text of a new page, as Markdown. Images and videos from the web become links.",
    },
  },
  run: async (args, { signal }) => {
    const { id, project_id, category, markdown } = args;
    const title = args.title === undefined ? undefined : textOf("title", args.title);
    const project = project_id ? await findProject(project_id) : undefined;

    if (!id) {
      if (!project) throw new Error("A new page needs a project_id. Use list_projects to find it.");
      const newTitle = textOf("title", title);
      const content = markdown?.trim() ? await markdownToDocument(markdown) : null;
      signal.throwIfAborted();
      const page = await pageQueries.createPage({ project_id, title: newTitle, category, content });
      emitDataChanged("pages", page.id);
      return {
        data: { id: page.id, link: itemUrl({ kind: "page", id: page.id }) },
        change: {
          summary: `Created page ${quote(newTitle)} in ${quote(project.name)}`,
          item: pageItem(page),
          undo: async () => {
            const keys = [pageContentKey(page.id), pageTitleKey(page.id)];
            await Promise.all(keys.map(flushAutosave));
            const current = await pageQueries.getPageById(page.id);
            checkUnchanged(quote(newTitle), current, page);
            if (keys.some(hasPendingAutosave)) {
              throw new Error(`Can't undo: ${quote(newTitle)} is being edited.`);
            }
            await deletePage(page);
          },
        },
      };
    }

    if (markdown) throw new Error("save_page only takes markdown for a new page. Use edit_page.");
    const page = await findPage(id);
    const fields: Partial<PageRow> = {};
    if (title !== undefined) fields.title = title;
    if (category) fields.category = category;
    if (project && project_id !== page.project_id) {
      fields.project_id = project_id;
      fields.sort_order = await pageQueries.nextSortOrder(project_id);
    }
    // Pages without a category show as notes.
    const { before, after } = diff({ ...page, category: page.category ?? "notes" }, fields);
    if (after.category) before.category = page.category;
    await changePage(page, after);

    const name = quote(after.title ?? page.title);
    const steps = [
      after.title && `renamed page ${quote(page.title)} to ${name}`,
      after.project_id && `moved ${after.title ? "it" : `page ${name}`} to ${quote(project!.name)}`,
      after.category &&
        `changed the category of ${after.title || after.project_id ? "it" : `page ${name}`} to ${after.category}`,
    ].filter(Boolean);
    const summary = steps.join(" and ");
    return {
      data: { id, title: after.title ?? page.title, project_id: after.project_id ?? page.project_id },
      change: {
        summary: summary[0].toUpperCase() + summary.slice(1),
        item: pageItem({ id, title: after.title ?? page.title }),
        undo: async () => {
          const { sort_order: _, ...values } = after;
          await flushAutosave(pageTitleKey(id));
          const current = await pageQueries.getPageById(id);
          checkUnchanged(name, current, values);
          if (before.project_id && !(await projectQueries.getProjectById(before.project_id))) {
            throw new Error("Can't undo: the project it was in was deleted.");
          }
          await changePage(current!, before);
        },
      },
    };
  },
};

const editPage: ToolSpec = {
  name: "edit_page",
  description:
    "Change the text of a page, or of a project's overview. Prefer append and replace_passage: they leave the rest as it is. replace_all asks the user first, and loses formatting that Markdown doesn't have, such as colors, everywhere. Images and videos that the text already has stay when their line stays, on its own. New ones from the web become links.",
  busy: "Editing a page",
  properties: {
    ...target,
    action: { type: "string", enum: ["append", "replace_passage", "replace_all"] },
    markdown: {
      type: "string",
      description: "The new text. For replace_passage it takes the place of the passage; empty removes it.",
    },
    passage: {
      type: "string",
      description:
        "For replace_passage: the exact Markdown from read_page to replace. It must occur exactly once, so include enough of the text around it.",
    },
  },
  required: ["action", "markdown"],
  approval: async (args, ctx) => {
    if (args.action !== "replace_all") return null;
    const text = await findText(args);
    await flushAutosave(text.key);
    const content = await text.read();
    const { length } = await documentToMarkdown(content);
    if (length === 0) return null;
    // Fails now rather than after the user agreed
    await markdownToDocument(args.markdown, content);
    approve(ctx, content);
    const empty = !args.markdown.trim();
    return {
      title: empty ? `Remove all text of ${text.name}?` : `Replace all text of ${text.name}?`,
      description: `Its ${count(length, "character")} of text will be ${empty ? "removed" : "replaced with this"}.`,
      code: empty ? undefined : args.markdown,
      confirmLabel: empty ? "Remove text" : "Replace text",
      destructive: true,
    };
  },
  run: async (args, ctx) => {
    const { signal } = ctx;
    const { action, markdown, passage } = args;
    if (action === "append" && !markdown.trim()) throw new Error("markdown is empty.");
    if (action === "replace_passage" && !passage) throw new Error("replace_passage needs a passage.");
    if (action !== "replace_passage" && passage) {
      throw new Error("passage only works with replace_passage.");
    }
    const text = await findText(args);
    const { before, after } = await replaceContent(text, async (content) => {
      if (action === "replace_all" && (await documentToMarkdown(content))) {
        checkApproved(ctx, text.name, content);
      }
      const changed =
        action === "append"
          ? await appendMarkdown(content, markdown)
          : action === "replace_all"
            ? await markdownToDocument(markdown, content)
            : await replacePassage(content, passage, markdown);
      signal.throwIfAborted();
      return changed;
    });
    if (after === before) throw new Error("Nothing was changed: the text is already like this.");
    text.changed();
    const verb = {
      append: "Added text to",
      replace_passage: "Edited",
      replace_all: "Replaced the text of",
    }[action as "append"];
    return {
      data: { edited: text.name, length: (await documentToMarkdown(after)).length },
      change: {
        summary: `${verb} ${text.name}`,
        item: text.item,
        undo: async () => {
          await replaceContent(text, (content) => {
            if (content !== after) throw new Error(`Can't undo: ${text.name} was changed since.`);
            return before;
          });
          text.changed();
        },
      },
    };
  },
};

const removePage: ToolSpec = {
  name: "delete_page",
  description: "Permanently delete a page of a project. The user is asked first.",
  busy: "Deleting a page",
  properties: { id: { type: "string" } },
  required: ["id"],
  approval: async ({ id }) => {
    const page = await findPage(id);
    const project = await findProject(page.project_id);
    return {
      title: `Delete page ${quote(page.title)}?`,
      description: `The page and its content will be permanently deleted from ${quote(project.name)}. This can't be undone.`,
      confirmLabel: "Delete page",
      destructive: true,
    };
  },
  run: async ({ id }) => {
    const page = await findPage(id);
    await deletePage(page);
    return {
      data: { deleted: page.title },
      change: { summary: `Deleted page ${quote(page.title)}` },
    };
  },
};

export const projectsTools: ToolModule = {
  name: "projects",
  description: "Projects, project categories, and the pages and overview text in projects",
  tools: [
    listProjects,
    getProject,
    saveProject,
    deleteProject,
    createCategory,
    deleteCategory,
    listPages,
    readPage,
    savePage,
    editPage,
    removePage,
  ],
};
