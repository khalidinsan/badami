import { useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Camera,
  ClipboardList,
  File,
  FileText,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { PageListItem } from "@/db/queries/pages";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import {
  PAGE_SIDEBAR_MAX,
  PAGE_SIDEBAR_MIN,
  useProjectView,
} from "@/stores/projectViewStore";
import type { ProjectRow } from "@/types/db";
import { PROJECT_ICONS, PROJECT_ICON_COLORS } from "./ProjectCard";
import { projectStatus } from "./projectStatus";

const CATEGORY_ICONS: Record<
  string,
  React.ComponentType<{ className?: string }>
> = {
  brief: ClipboardList,
  feature: Zap,
  screenshot: Camera,
  notes: StickyNote,
  custom: File,
};

interface ProjectPageSidebarProps {
  project: ProjectRow;
  /** Null until the first load succeeds */
  pages: PageListItem[] | null;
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
  const [{ pageSearch, sidebarOpen, sidebarWidth }, updateView] = useProjectView(projectId);
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ x: 0, width: 0 });

  const showContent = () => updateView({ section: "content" });
  const archived = project.status === "archived";
  const IconComponent = PROJECT_ICONS[project.icon ?? ""] ?? FileText;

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

  return (
    <div
      className={cn(
        "glass-page-sidebar relative h-full shrink-0 overflow-hidden",
        !dragging && "transition-[width] duration-200",
        !sidebarOpen && "border-r-0",
      )}
      style={{ width: sidebarOpen ? sidebarWidth : 0 }}
      inert={!sidebarOpen}
    >
      <div className="flex h-full flex-col" style={{ width: sidebarWidth }}>
        <div className="p-3">
          <Button
            variant="ghost"
            size="sm"
            className="mb-2 w-full justify-start gap-2 text-xs text-muted-foreground"
            onClick={() => useAppTabStore.getState().openPath("/projects")}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All projects
          </Button>

          <div className="flex items-center gap-2 px-2">
            <div
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded",
                PROJECT_ICON_COLORS[project.color ?? ""] ?? "bg-muted text-muted-foreground",
              )}
            >
              <IconComponent className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{project.name}</p>
              <Badge variant="outline" className="text-[10px]">
                {projectStatus(project.status).label}
              </Badge>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Project actions"
                  className="h-6 w-6 shrink-0"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onEdit}>
                  <Pencil className="mr-2 h-3.5 w-3.5" />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onArchive}>
                  {archived ? (
                    <ArchiveRestore className="mr-2 h-3.5 w-3.5" />
                  ) : (
                    <Archive className="mr-2 h-3.5 w-3.5" />
                  )}
                  {archived ? "Restore" : "Archive"}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive" onClick={onDelete}>
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <Separator />

        {/* Search */}
        <div className="relative px-3 py-2">
          <Search className="absolute left-5 top-3.5 h-3 w-3 text-muted-foreground/50" />
          <input
            value={pageSearch}
            onChange={(e) => updateView({ pageSearch: e.target.value })}
            placeholder="Search pages..."
            aria-label="Search pages"
            className="w-full rounded-md bg-muted/40 py-1 pl-6 pr-6 text-xs outline-none placeholder:text-muted-foreground/40 focus:bg-muted/60"
          />
          {pageSearch && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => updateView({ pageSearch: "" })}
              className="absolute right-5 top-3.5"
            >
              <X className="h-3 w-3 text-muted-foreground/50" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between px-3 pb-1">
          <span className="text-xs font-medium text-muted-foreground">
            Pages
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="New page"
            className="h-5 w-5"
            onClick={onCreatePage}
            disabled={creating}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="sidebar-scroll flex-1">
          <div className="min-w-max space-y-0.5 px-2 pb-2">
            {!query && (
              <Link
                to="/projects/$projectId"
                params={{ projectId }}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent"
                activeProps={{ className: "bg-accent font-medium" }}
                activeOptions={{ exact: true }}
                onClick={showContent}
              >
                <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                Overview
              </Link>
            )}
            {!pages ? (
              error ? (
                <ErrorState compact title="Couldn't load pages" onRetry={onRetry} />
              ) : (
                <LoadingState compact label="Loading pages..." />
              )
            ) : pages.length === 0 ? (
              <EmptyState
                compact
                title="No pages yet"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={onCreatePage}
                    disabled={creating}
                  >
                    New page
                  </Button>
                }
              />
            ) : filteredPages.length === 0 ? (
              <EmptyState
                compact
                title="No pages match"
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => updateView({ pageSearch: "" })}
                  >
                    Clear search
                  </Button>
                }
              />
            ) : (
              filteredPages.map((page) => {
                const CatIcon = CATEGORY_ICONS[page.category ?? ""] ?? File;
                return (
                  <ContextMenu key={page.id}>
                    <ContextMenuTrigger className="block">
                      <Link
                        to="/projects/$projectId/pages/$pageId"
                        params={{ projectId, pageId: page.id }}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent"
                        activeProps={{ className: "bg-accent font-medium" }}
                        onClick={showContent}
                      >
                        <CatIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="truncate">{page.title || "Untitled Page"}</span>
                      </Link>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <ContextMenuItem onClick={() => onRenamePage(page)}>
                        <Pencil /> Rename
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem variant="destructive" onClick={() => onDeletePage(page.id)}>
                        <Trash2 /> Delete
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Resize handle */}
      <div
        className="absolute right-0 top-0 h-full w-1 cursor-col-resize hover:bg-[#007AFF]/30 active:bg-[#007AFF]/50"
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
    </div>
  );
}
