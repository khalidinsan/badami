import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Box, ChevronDown, FileText, SquareCheck, type LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { isMacOS } from "@/lib/platform";
import type { Destination, Draft, Meaning } from "@/lib/quickAdd/types";
import { ProjectPicker, projectPickerHeight } from "./ProjectPicker";
import type { QuickProject } from "./projects";

const MOD = isMacOS() ? "⌘" : "Ctrl";
const ICONS: Record<Destination, LucideIcon> = { task: SquareCheck, page: FileText, shelf: Box };
/** The foot below the menu, and some air */
const AROUND = 72;
const MENU_HEIGHT = 172;

export interface GoesToHandle {
  /** Same as the choice in the menu. A page asks for its project first when there is none. */
  choose: (to: Destination) => void;
}

/** Where it will be saved, and the menu to change that. */
export function GoesTo({
  draft,
  meaning,
  projects,
  onChange,
  onRoom,
  onOpen,
  onDone,
  ref,
}: {
  draft: Draft;
  meaning: Meaning;
  projects: QuickProject[];
  onChange: (change: Partial<Draft>) => void;
  onRoom: (height: number | null) => Promise<void>;
  onOpen: (open: boolean) => void;
  /** Closed: back to what was being written */
  onDone: () => void;
  ref: Ref<GoesToHandle>;
}) {
  const [open, setOpen] = useState<"menu" | "projects" | null>(null);
  const current = useRef(open);
  /** What was chosen before a page without a project, for Esc */
  const former = useRef<Destination | null>(null);

  const show = async (what: "menu" | "projects" | null) => {
    current.current = what;
    onOpen(what !== null);
    if (what) await onRoom((what === "menu" ? MENU_HEIGHT : projectPickerHeight(projects.length)) + AROUND);
    else void onRoom(null);
    // Something else was asked while the window grew
    if (current.current === what) setOpen(what);
  };
  const choose = (to: Destination) => {
    if (to === "page" && !meaning.projectId) {
      if (draft.destination !== "page") former.current = draft.destination;
      onChange({ destination: "page" });
      void show("projects");
    } else {
      onChange({ destination: to });
      if (current.current) void show(null);
    }
  };
  useImperativeHandle(ref, () => ({ choose }));

  const project = projects.find((p) => p.id === meaning.projectId);
  const page = project ? `Page in ${project.name}` : "Page";
  // Without a project it can't be saved as a page yet, but it is what was asked for
  const destination = draft.destination === "page" ? "page" : meaning.destination;
  const Icon = ICONS[destination];
  const name = { task: "Tasks", page, shelf: "Shelf" }[destination];
  const files = draft.files.length;

  const menu = (): MenuDef => ({
    groups: [
      {
        items: [
          {
            label: "Task",
            icon: ICONS.task,
            sub: draft.note?.includes('"checkListItem"') ? "The checklist becomes its steps" : "On your list of tasks",
            keys: [MOD, "1"],
            checked: destination === "task",
            onSelect: () => choose("task"),
          },
          {
            label: project ? page : "Page in a project",
            icon: ICONS.page,
            sub: "The first line becomes its name",
            keys: [MOD, "2"],
            checked: destination === "page",
            onSelect: () => choose("page"),
          },
          {
            label: "Shelf",
            icon: ICONS.shelf,
            sub: "Decide later",
            keys: [MOD, "3"],
            checked: destination === "shelf",
            onSelect: () => choose("shelf"),
          },
        ],
      },
    ],
  });
  const onCloseAutoFocus = (e: Event) => {
    e.preventDefault();
    // The projects may have opened in its place
    if (!current.current) onDone();
  };

  return (
    <Popover open={open === "projects"} onOpenChange={(next) => !next && void show(null)}>
      <DropdownMenu
        open={open === "menu"}
        onOpenChange={(next) => {
          if (next) void show("menu");
          else if (current.current === "menu") void show(null);
        }}
      >
        <PopoverAnchor asChild>
          {/* Opens on the click, not on the press: the window grows, which puts the menu under the
              pointer, and letting go there would choose an item. */}
          <DropdownMenuTrigger
            asChild
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => void show(current.current === "menu" ? null : "menu")}
          >
            <button
              type="button"
              aria-label={`Goes to ${name}`}
              className="press flex h-7 min-w-0 items-center gap-1.5 rounded-full bg-blue-soft px-2.5 text-xs font-semibold text-blue-ink outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:ring-[1.5px] aria-expanded:ring-ring"
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">
                {name}
                {files > 0 && `, with ${files} ${files === 1 ? "file" : "files"}`}
              </span>
              <ChevronDown className="size-3 shrink-0" />
            </button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent side="top" align="start" className="w-80 bg-card" menu={menu} onCloseAutoFocus={onCloseAutoFocus} />
      </DropdownMenu>
      <PopoverContent
        side="top"
        align="start"
        className="w-auto bg-card p-1.5"
        onEscapeKeyDown={() => onChange({ destination: former.current })}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ProjectPicker
          projects={projects}
          value={meaning.projectId}
          onSelect={(id) => {
            onChange({ destination: "page", picked: { ...draft.picked, projectId: id } });
            void show(null);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
