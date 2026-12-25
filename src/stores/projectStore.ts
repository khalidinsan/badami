import { create } from "zustand";
import { toast } from "sonner";
import type { ProjectRow, ProjectCategoryRow } from "@/types/db";
import * as projectQueries from "@/db/queries/projects";
import * as categoryQueries from "@/db/queries/projectCategories";
import { getPagesByProject } from "@/db/queries/pages";
import { useAppTabStore } from "@/stores/appTabStore";
import { cancelAutosave, flushAutosave } from "@/lib/autosave";
import { pageContentKey, pageTitleKey, projectContentKey } from "@/lib/contentDrafts";
import { emitDataChanged, onDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { now as nowISO } from "@/lib/dateUtils";

export interface ProjectFormData {
  name: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  category?: string | null;
  status?: string;
}

interface ProjectState {
  /** All projects, archived ones included */
  projects: ProjectRow[];
  categories: ProjectCategoryRow[];
  loading: boolean;
  /** True once a load succeeded */
  loaded: boolean;
  /** Why the last load failed */
  error: unknown;

  /** Never rejects: a failure ends up in `error`. */
  loadProjects: () => Promise<void>;
  /** Rejects on failure. */
  createProject: (data: ProjectFormData) => Promise<void>;
  /** Optimistic. Rolls back and rejects on failure. */
  updateProject: (id: string, data: Partial<ProjectFormData>) => Promise<void>;
  /** Archive or restore, with an Undo. Reports its own failure. */
  setArchived: (id: string, archived: boolean) => Promise<void>;
  /** Deletes the project and closes its tabs. Rejects on failure. */
  deleteProject: (id: string) => Promise<void>;

  /** Rejects on failure, also when the name is taken. */
  createCategory: (name: string) => Promise<ProjectCategoryRow>;
  /** Rejects on failure. */
  deleteCategory: (id: string) => Promise<void>;
}

/** Update the tab's title, unless the user gave the tab a name of their own. */
export function renameProjectTab(projectId: string, from: string, to: string) {
  const { tabs, renameTab } = useAppTabStore.getState();
  const tab = tabs.find((t) => t.type === "project" && t.contextId === projectId);
  if (tab && tab.title === from && from !== to) renameTab(tab.id, to);
}

let loadRun = 0;
// Changes at the start and end of a write, so a load that overlaps one starts over.
let writes = 0;

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  categories: [],
  loading: false,
  loaded: false,
  error: null,

  loadProjects: async () => {
    const run = ++loadRun;
    set({ loading: true });
    try {
      let result: [ProjectRow[], ProjectCategoryRow[]];
      let writesBefore: number;
      do {
        writesBefore = writes;
        result = await Promise.all([
          projectQueries.getProjects(),
          categoryQueries.getProjectCategories(),
        ]);
      } while (writesBefore !== writes);
      if (run !== loadRun) return;

      const [projects, categories] = result;
      const oldNames = new Map(get().projects.map((p) => [p.id, p.name]));
      set({ projects, categories, loading: false, loaded: true, error: null });
      for (const { id, name } of projects) renameProjectTab(id, oldNames.get(id) ?? name, name);
    } catch (error) {
      if (run !== loadRun) return;
      console.error("Failed to load projects", error);
      set({ loading: false, error });
    }
  },

  createProject: async (data) => {
    writes++;
    try {
      const project = await projectQueries.createProject(data);
      set((s) => ({ projects: [...s.projects, project] }));
      emitDataChanged("projects", project.id);
      toast.success("Project created");
    } finally {
      writes++;
    }
  },

  updateProject: async (id, data) => {
    const previous = get().projects.find((p) => p.id === id);
    const patch = (changes: Partial<ProjectRow>) =>
      set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...changes } : p)) }));

    writes++;
    patch({ ...data, updated_at: nowISO() });
    try {
      await projectQueries.updateProject(id, data);
      if (previous && data.name) renameProjectTab(id, previous.name, data.name);
      emitDataChanged("projects", id);
    } catch (err) {
      if (previous) {
        const keys = Object.keys(data) as (keyof ProjectFormData)[];
        patch(Object.fromEntries(keys.map((key) => [key, previous[key]])));
      }
      throw err;
    } finally {
      writes++;
    }
  },

  setArchived: async (id, archived) => {
    const previous = get().projects.find((p) => p.id === id)?.status;
    if (!previous) return;
    try {
      await get().updateProject(id, { status: archived ? "archived" : "active" });
    } catch (err) {
      toastError(archived ? "Couldn't archive project" : "Couldn't restore project", err);
      return;
    }
    toast.success(archived ? "Project archived" : "Project restored", {
      action: {
        label: "Undo",
        onClick: () => {
          get()
            .updateProject(id, { status: previous })
            .catch((err) => toastError("Couldn't undo", err));
        },
      },
    });
  },

  deleteProject: async (id) => {
    const pages = await getPagesByProject(id);
    const autosaves = [
      projectContentKey(id),
      ...pages.flatMap((page) => [pageContentKey(page.id), pageTitleKey(page.id)]),
    ];
    // Let running saves finish, so they don't fail on a project that is gone.
    await Promise.all(autosaves.map(flushAutosave));

    writes++;
    try {
      await projectQueries.deleteProject(id);
    } finally {
      writes++;
    }
    autosaves.forEach(cancelAutosave);
    useAppTabStore.getState().closeProjectTabs(id);
    set((s) => ({ projects: s.projects.filter((p) => p.id !== id) }));
    emitDataChanged("projects", id);
    // These lost their link to the project.
    for (const kind of ["tasks", "servers", "credentials", "connections", "api"] as const) {
      emitDataChanged(kind);
    }
    toast.success("Project deleted");
  },

  createCategory: async (name) => {
    const { categories } = get();
    if (categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("This category already exists.");
    }
    const slug = name.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
    // Different names can share a slug, such as "C++" and "C#".
    const free = slug && !categories.some((c) => c.id === slug);
    const id = free ? slug : `${slug || "cat"}_${Date.now()}`;
    writes++;
    try {
      const created = await categoryQueries.createProjectCategory({ id, name });
      set((s) => ({ categories: [...s.categories, created] }));
      emitDataChanged("projects");
      return created;
    } finally {
      writes++;
    }
  },

  deleteCategory: async (id) => {
    writes++;
    try {
      await categoryQueries.deleteProjectCategory(id);
      set((s) => ({
        categories: s.categories.filter((c) => c.id !== id),
        projects: s.projects.map((p) => (p.category === id ? { ...p, category: null } : p)),
      }));
      emitDataChanged("projects");
    } finally {
      writes++;
    }
  },
}));

// This window's own writes are already in the store.
onDataChanged(["projects"], (change) => {
  const { loaded, loadProjects } = useProjectStore.getState();
  if (loaded && (!change.local || change.kind === "all")) void loadProjects();
});
