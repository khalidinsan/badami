import { useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Home, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { SearchField } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse, EASE_LEAVE, EASE_OUT, ListRow, RollingNumber } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/view-state";
import type { PageListItem } from "@/db/queries/pages";
import { errorText } from "@/lib/errors";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useAppTabStore } from "@/stores/appTabStore";
import { PAGE_SIDEBAR_MAX, PAGE_SIDEBAR_MIN, useProjectView } from "@/stores/projectViewStore";
import type { ProjectRow } from "@/types/db";
import { ActionContextMenu, ActionMenuButton, projectMenu } from "./ActionMenu";
import { FailedLine } from "./FailedLine";
import { ProjectPlate } from "./ProjectCard";
import { PROJECT_SECTIONS } from "./projectSections";
import { projectStatus } from "./projectStatus";
import { pageIcon } from "./ProjectPagesContext";
import type { MenuDef } from "@/components/ui/menu";

const rowClass = (selected: boolean) =>
  cn(
    "flex h-[34px] w-full min-w-0 items-center gap-2.5 rounded-xl px-3 text-left text-[13px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&>svg]:size-4 [&>svg]:shrink-0",
    selected
      ? "bg-blue-soft font-semibold text-blue-ink"
      : "font-medium text-foreground hover:bg-well [&>svg]:text-ink-2",
  );

interface ProjectPageSidebarProps {
  ref?: Ref<HTMLDivElement>;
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
  /** Has to reject on failure */
  onRenamePage: (id: string, title: string) => Promise<void>;
  onDeletePage: (id: string) => void;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

export function ProjectPageSidebar({
  ref,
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

  const query = pageSearch.trim().toLowerCase();
  const filteredPages = useMemo(
    () =>
      (pages ?? []).filter(
        (p) => !query || p.title.toLowerCase().includes(query) || (p.category ?? "").toLowerCase().includes(query),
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
      ref={ref}
      initial={{ opacity: 0, x: -24 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -24, transition: { duration: 0.16, ease: EASE_LEAVE } }}
      transition={{ duration: 0.26, ease: EASE_OUT }}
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
              <Tip label={project.name}>
                <p className="truncate font-display text-[15px] leading-5 font-semibold">{project.name}</p>
              </Tip>
              <p className="text-[11px] text-muted-foreground">{projectStatus(project.status).label}</p>
            </div>
            <ActionMenuButton
              label="Project actions"
              menu={() => projectMenu(project, { openTasks: openTaskCount, onEdit, onArchive, onDelete })}
            />
          </div>
        </div>

        <div className="px-2.5 pb-2">
          <SearchField
            value={pageSearch}
            onChange={(value) => updateView({ pageSearch: value })}
            label="Search pages"
            className="[&_input]:h-8 [&_input]:border-transparent [&_input]:bg-well [&_input]:text-xs"
          />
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
                    <RollingNumber value={openTaskCount} />
                  </span>
                ),
              )}
              <p className="px-3 pt-3 pb-1 text-[11px] font-semibold text-muted-foreground">Pages</p>
            </>
          )}

          {!pages ? (
            error ? (
              <FailedLine text="Couldn't load the pages" onRetry={onRetry} />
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
              icon={Search}
              title="No pages match"
              action={
                <Button size="sm" variant="secondary" onClick={() => updateView({ pageSearch: "" })}>
                  Clear search
                </Button>
              }
            />
          ) : (
            <AnimatePresence initial={false}>
              {filteredPages.map((page) => (
                <ListRow key={page.id}>
                  <PageRow
                    page={page}
                    projectId={projectId}
                    selected={section === "content" && page.id === pageId}
                    onOpen={showContent}
                    onRename={onRenamePage}
                    onDelete={onDeletePage}
                  />
                </ListRow>
              ))}
            </AnimatePresence>
          )}

          {!query && (
            <div className="space-y-0.5 pt-1">
              <p className="px-3 pt-2 pb-1 text-[11px] font-semibold text-muted-foreground">Linked</p>
              {PROJECT_SECTIONS.map(({ value }) => value !== "content" && value !== "tasks" && sectionRow(value))}
            </div>
          )}
        </div>

        <div className="border-t border-border p-2.5">
          <Button variant="ghost" className="w-full justify-start px-3" onClick={onCreatePage} loading={creating}>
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

function PageRow({
  page,
  projectId,
  selected,
  onOpen,
  onRename,
  onDelete,
}: {
  page: PageListItem;
  projectId: string;
  selected: boolean;
  onOpen: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const Icon = pageIcon(page.category);
  const title = page.title || "Untitled page";
  if (renaming) return <RenameRow page={page} onRename={onRename} onDone={() => setRenaming(false)} />;

  const menu = (): MenuDef => ({
    groups: [{ items: [{ label: "Rename", icon: Pencil, takesFocus: true, onSelect: () => setRenaming(true) }] }],
    danger: [{ label: "Delete page", icon: Trash2, onSelect: () => onDelete(page.id) }],
  });
  return (
    <ContextMenu>
      <ContextMenuTrigger className="group/page relative block">
        <Link
          to="/projects/$projectId/pages/$pageId"
          params={{ projectId, pageId: page.id }}
          className={rowClass(selected)}
          onClick={onOpen}
          onDoubleClick={() => setRenaming(true)}
        >
          <Icon />
          <span className="truncate group-focus-within/page:pr-5 group-hover/page:pr-5">{title}</span>
        </Link>
        <ActionMenuButton
          label={`Actions for ${title}`}
          menu={menu}
          className="absolute top-[5px] right-1.5 size-6 opacity-0 group-focus-within/page:opacity-100 group-hover/page:opacity-100 aria-expanded:opacity-100"
        />
      </ContextMenuTrigger>
      <ActionContextMenu menu={menu} />
    </ContextMenu>
  );
}

/** The title as a field in its row. Enter or leaving saves, Escape puts the old one back. */
function RenameRow({
  page,
  onRename,
  onDone,
}: {
  page: PageListItem;
  onRename: (id: string, title: string) => Promise<void>;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(page.title);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const Icon = pageIcon(page.category);

  const save = async () => {
    const text = title.trim();
    if (busy.current) return;
    if (text === page.title) return onDone();
    if (!text) return setError("Give the page a title first.");
    busy.current = true;
    try {
      await onRename(page.id, text);
      onDone();
    } catch (err) {
      setError(`Couldn't rename the page. ${errorText(err)}`);
    } finally {
      busy.current = false;
    }
  };

  return (
    <div className="py-0.5 pl-3">
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-ink-2" />
        <Input
          autoFocus
          value={title}
          aria-label="Page title"
          aria-invalid={!!error || undefined}
          className="h-[30px] rounded-[10px] px-2 text-[13px]"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setTitle(e.target.value);
            setError(null);
          }}
          onBlur={() => {
            // The old name stays
            if (title.trim()) void save();
            else onDone();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
            if (e.key !== "Escape") return;
            e.preventDefault();
            onDone();
          }}
        />
      </div>
      <Collapse open={!!error}>
        <p role="alert" className="pt-1 pb-0.5 text-xs text-danger-ink">
          {error}
        </p>
      </Collapse>
    </div>
  );
}
