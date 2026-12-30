import { useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Camera,
  ClipboardList,
  File,
  Home,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import type { PageListItem } from "@/db/queries/pages";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { PAGE_SIDEBAR_MAX, PAGE_SIDEBAR_MIN, useProjectView } from "@/stores/projectViewStore";
import type { ProjectRow } from "@/types/db";
import { ActionContextMenu, ActionMenuButton, type MenuAction } from "./ActionMenu";
import { ProjectPlate } from "./ProjectCard";
import { PROJECT_SECTIONS } from "./projectSections";
import { projectStatus } from "./projectStatus";

const CATEGORY_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  brief: ClipboardList,
  feature: Zap,
  screenshot: Camera,
  notes: StickyNote,
  custom: File,
};

const rowClass = (selected: boolean) =>
  cn(
    "flex h-[34px] w-full min-w-0 items-center gap-2.5 rounded-xl px-3 text-left text-[13px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&>svg]:size-4 [&>svg]:shrink-0",
    selected
      ? "bg-blue-soft font-semibold text-blue-ink"
      : "font-medium text-foreground hover:bg-well [&>svg]:text-ink-2",
  );

interface ProjectPageSidebarProps {
  project: ProjectRow;
  /** Null until the first load succeeds */
  pages: PageListItem[] | null;
  /** The page that is open, also behind another section */
  pageId: string | undefined;
  openTaskCount: number;
  error: unknown;
  onRetry: () => void;
  creating: boolean;
  onCreatePage: () => void;
  onRenamePage: (page: PageListItem) => void;
  onDeletePage: (id: string) => void;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

export function ProjectPageSidebar({
  project,
  pages,
  pageId,
  openTaskCount,
  error,
  onRetry,
  creating,
  onCreatePage,
  onRenamePage,
  onDeletePage,
  onEdit,
  onArchive,
  onDelete,
}: ProjectPageSidebarProps) {
  const projectId = project.id;
  const [{ section, pageSearch, sidebarWidth }, updateView] = useProjectView(projectId);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ x: 0, width: 0 });

  const showContent = () => updateView({ section: "content" });
  const archived = project.status === "archived";

  const query = pageSearch.trim().toLowerCase();
  const filteredPages = useMemo(
    () =>
      (pages ?? []).filter(
        (p) =>
          !query ||
          p.title.toLowerCase().includes(query) ||
          (p.category ?? "").toLowerCase().includes(query),
      ),
    [pages, query],
  );

  const sectionRow = (value: (typeof PROJECT_SECTIONS)[number]["value"], after?: ReactNode) =>
    PROJECT_SECTIONS.filter((s) => s.value === value).map(({ label, icon: Icon }) => (
      <button
        key={value}
        type="button"
        aria-pressed={section === value}
        onClick={() => updateView({ section: value })}
        className={rowClass(section === value)}
      >
        <Icon />
        <span className="truncate">{label}</span>
        {after}
      </button>
    ));

  return (
    <motion.div
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
      className="relative h-full shrink-0"
      style={{ width: sidebarWidth }}
    >
      <nav aria-label={project.name} className="surface-card flex h-full flex-col overflow-hidden">
        <div className="px-2.5 pt-2.5 pb-2">
          <Button
            variant="ghost"
            size="xs"
            className="mb-1.5 text-muted-foreground"
            onClick={() => useAppTabStore.getState().openPath("/projects")}
          >
            <ArrowLeft />
            All projects
          </Button>

          <div className="flex items-center gap-2.5 pl-1.5">
            <ProjectPlate icon={project.icon} color={project.color} className="size-8 rounded-lg" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-[15px] leading-5 font-semibold" title={project.name}>
                {project.name}
              </p>
              <p className="text-[11px] text-muted-foreground">{projectStatus(project.status).label}</p>
            </div>
            <ActionMenuButton
              label="Project actions"
              actions={[
                { label: "Edit", icon: Pencil, run: onEdit },
                archived
                  ? { label: "Restore", icon: ArchiveRestore, run: onArchive }
                  : { label: "Archive", icon: Archive, run: onArchive },
                { label: "Delete", icon: Trash2, run: onDelete, destructive: true },
              ]}
            />
          </div>
        </div>

        <div className="relative px-2.5 pb-2">
          <Search className="pointer-events-none absolute top-2 left-5 size-3.5 text-muted-foreground" />
          <input
            value={pageSearch}
            onChange={(e) => updateView({ pageSearch: e.target.value })}
            placeholder="Search pages"
            aria-label="Search pages"
            className="h-[30px] w-full rounded-full bg-well pr-8 pl-8 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
          {pageSearch && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => updateView({ pageSearch: "" })}
              className="absolute top-[3px] right-3.5 grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="sidebar-scroll min-h-0 flex-1 space-y-0.5 px-2.5 pb-2.5">
          {!query && (
            <>
              <Link
                to="/projects/$projectId"
                params={{ projectId }}
                className={rowClass(section === "content" && !pageId)}
                onClick={showContent}
              >
                <Home />
                <span className="truncate">Overview</span>
              </Link>
              {sectionRow(
                "tasks",
                openTaskCount > 0 && (
                  <span
                    aria-label={`${openTaskCount} open`}
                    className="ml-auto rounded-full bg-track px-1.5 text-[11px] leading-[18px] font-semibold text-ink-2"
                  >
                    {openTaskCount}
                  </span>
                ),
              )}
              <p className="px-3 pt-3 pb-1 text-[11px] font-semibold text-muted-foreground">Pages</p>
            </>
          )}

          {!pages ? (
            error ? (
              <ErrorState compact title="Couldn't load pages" onRetry={onRetry} />
            ) : (
              <div role="status" className="view-state-delayed space-y-3 px-3 py-2">
                <span className="sr-only">Loading pages</span>
                <Skeleton className="h-4 w-4/5" />
                <Skeleton className="h-4 w-3/5" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            )
          ) : pages.length === 0 ? (
            <p className="px-3 py-1 text-xs text-muted-foreground">No pages yet</p>
          ) : filteredPages.length === 0 ? (
            <EmptyState
              compact
              title="No pages match"
              action={
                <Button size="sm" variant="secondary" onClick={() => updateView({ pageSearch: "" })}>
                  Clear search
                </Button>
              }
            />
          ) : (
            filteredPages.map((page) => {
              const Icon = CATEGORY_ICONS[page.category ?? ""] ?? File;
              const title = page.title || "Untitled Page";
              const actions: MenuAction[] = [
                { label: "Rename", icon: Pencil, run: () => onRenamePage(page) },
                { label: "Delete", icon: Trash2, run: () => onDeletePage(page.id), destructive: true },
              ];
              return (
                <ContextMenu key={page.id}>
                  <ContextMenuTrigger className="group/page relative block">
                    <Link
                      to="/projects/$projectId/pages/$pageId"
                      params={{ projectId, pageId: page.id }}
                      className={rowClass(section === "content" && page.id === pageId)}
                      title={title}
                      onClick={showContent}
                    >
                      <Icon />
                      <span className="truncate group-focus-within/page:pr-5 group-hover/page:pr-5">{title}</span>
                    </Link>
                    <ActionMenuButton
                      label={`Actions for ${title}`}
                      actions={actions}
                      className="absolute top-[5px] right-1.5 size-6 opacity-0 group-focus-within/page:opacity-100 group-hover/page:opacity-100 data-[state=open]:opacity-100"
                    />
                  </ContextMenuTrigger>
                  <ActionContextMenu actions={actions} />
                </ContextMenu>
              );
            })
          )}

          {!query && (
            <div className="space-y-0.5 pt-1">
              <p className="px-3 pt-2 pb-1 text-[11px] font-semibold text-muted-foreground">Linked</p>
              {PROJECT_SECTIONS.map(({ value }) => value !== "content" && value !== "tasks" && sectionRow(value))}
            </div>
          )}
        </div>

        <div className="border-t border-border p-2.5">
          <Button
            variant="ghost"
            className="w-full justify-start px-3"
            onClick={onCreatePage}
            loading={creating}
          >
            <Plus />
            {creating ? "Adding page" : "New page"}
          </Button>
        </div>
      </nav>

      {/* Resize handle, in the gap beside the card */}
      <div
        className={cn(
          "absolute inset-y-5 -right-2.5 w-1 cursor-col-resize rounded-full transition-colors before:absolute before:inset-y-0 before:-inset-x-1.5 hover:bg-primary/30",
          dragging && "bg-primary/50",
        )}
        onPointerDown={(e) => {
          dragStart.current = { x: e.clientX, width: sidebarWidth };
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const width = dragStart.current.width + e.clientX - dragStart.current.x;
          updateView({ sidebarWidth: Math.min(PAGE_SIDEBAR_MAX, Math.max(PAGE_SIDEBAR_MIN, width)) });
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
      />
    </motion.div>
  );
}
