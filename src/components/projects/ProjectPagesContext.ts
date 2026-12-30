import { createContext, useContext } from "react";
import { Camera, ClipboardList, File, StickyNote, Zap } from "lucide-react";
import type { PageListItem } from "@/db/queries/pages";

export const PAGE_CATEGORIES = [
  { value: "brief", label: "Brief", icon: ClipboardList },
  { value: "feature", label: "Feature", icon: Zap },
  { value: "screenshot", label: "Screenshot", icon: Camera },
  { value: "notes", label: "Notes", icon: StickyNote },
  { value: "custom", label: "Custom", icon: File },
];

export const pageIcon = (category: string | null) =>
  PAGE_CATEGORIES.find((c) => c.value === category)?.icon ?? File;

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
