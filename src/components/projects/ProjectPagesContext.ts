import { createContext, useContext } from "react";
import type { PageListItem } from "@/db/queries/pages";

export const PAGE_CATEGORIES = [
  { value: "brief", label: "Brief" },
  { value: "feature", label: "Feature" },
  { value: "screenshot", label: "Screenshot" },
  { value: "notes", label: "Notes" },
  { value: "custom", label: "Custom" },
];

/** The project's pages, shared by the sidebar and the open page. */
interface ProjectPages {
  pages: PageListItem[];
  /** Change what is shown. The caller saves it. */
  patchPage: (id: string, patch: Partial<Omit<PageListItem, "id">>) => void;
  /** Asks first, and leaves the page if it is open. */
  deletePage: (id: string) => Promise<void>;
  /** Adds a page and opens it. */
  createPage: () => void;
  creating: boolean;
  /** Loaded, and the project has no pages and no tasks yet */
  isNew: boolean;
}

export const ProjectPagesContext = createContext<ProjectPages | null>(null);

export function useProjectPages(): ProjectPages {
  const value = useContext(ProjectPagesContext);
  if (!value) throw new Error("useProjectPages needs a project around it");
  return value;
}
