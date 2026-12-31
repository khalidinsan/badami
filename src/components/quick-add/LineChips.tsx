import { useState, type ReactNode } from "react";
import { Bell, Calendar, Flag, Folder, Repeat, X } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { dayLabel, PRIORITIES } from "@/components/tasks/taskDisplay";
import { DatePanel } from "@/components/ui/date-picker";
import { Popover, PopoverAnchor, PopoverContent, PopoverRow, PopoverRows, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TimePicker } from "@/components/ui/time-picker";
import { today } from "@/lib/dateUtils";
import type { Draft, Meaning, Picked, Token, TokenKind } from "@/lib/quickAdd/types";
import { describeRRule } from "@/lib/recurrence";
import { cn } from "@/lib/utils";
import { ProjectPicker, projectPickerHeight } from "./ProjectPicker";
import type { QuickProject } from "./projects";

const KINDS: TokenKind[] = ["date", "project", "priority"];
const PICKED_KEY = { date: "date", project: "projectId", priority: "priority" } as const;
/** How much of the window each picker needs. A time opens in the middle, over the days. */
const HEIGHTS = { date: 380, priority: 184 };

const NEVER = "never";
const REPEATS = [
  { value: NEVER, label: "Doesn't repeat" },
  { value: "RRULE:FREQ=DAILY", label: "Every day" },
  { value: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", label: "Weekdays" },
  { value: "RRULE:FREQ=WEEKLY", label: "Every week" },
  { value: "RRULE:FREQ=MONTHLY", label: "Every month" },
];

interface LineChipsProps {
  draft: Draft;
  onDraft: (change: Partial<Draft>) => void;
  meaning: Meaning;
  tokens: Token[];
  projects: QuickProject[];
  offer?: TokenKind[];
  more?: ReactNode;
  onRoom?: (height: number | null) => void | Promise<void>;
  readOnly?: boolean;
  /** A picker closed or a chip went away: back to the field */
  onDone: () => void;
  className?: string;
}

/** What the line means, one chip each: click to change it, x to keep the words as text. */
export function LineChips({
  draft,
  onDraft,
  meaning,
  tokens,
  projects,
  offer = [],
  more,
  onRoom,
  readOnly,
  onDone,
  className,
}: LineChipsProps) {
  const [open, setOpen] = useState<TokenKind | null>(null);

  const show = async (kind: TokenKind, chip: HTMLElement) => {
    const height = kind === "project" ? projectPickerHeight(projects.length) : HEIGHTS[kind];
    await onRoom?.(chip.getBoundingClientRect().bottom + height + 16);
    setOpen(kind);
  };
  const close = () => {
    setOpen(null);
    void onRoom?.(null);
  };
  const pick = (value: Picked) => onDraft({ picked: { ...draft.picked, ...value } });
  const clear = (kind: TokenKind) => {
    const picked = { ...draft.picked };
    delete picked[PICKED_KEY[kind]];
    const token = tokens.find((t) => t.kind === kind);
    onDraft({ picked, ...(token && { ignored: [...draft.ignored, token.text] }) });
  };

  const project = projects.find((p) => p.id === meaning.projectId);
  const priority = PRIORITIES.find((p) => p.value === meaning.priority);
  const { date, time, repeat } = meaning;
  const pickDate = (change: Partial<NonNullable<Picked["date"]>>) =>
    pick({ date: { date: date ?? today(), time, repeat, ...change } });

  const chips: Record<TokenKind, { look: string; content: ReactNode; label: string; clear: string } | null> = {
    date: date
      ? {
          look: "bg-almond-soft text-almond-ink",
          content: (
            <>
              {time ? <Bell /> : repeat ? <Repeat /> : <Calendar />}
              {[[dayLabel(date), time].filter(Boolean).join(" "), time && "reminder", repeat && describeRRule(repeat)]
                .filter(Boolean)
                .join(", ")}
            </>
          ),
          label: "Change the date",
          clear: "Remove the date",
        }
      : null,
    project: project
      ? {
          look: "bg-blue-soft text-blue-ink",
          content: (
            <>
              <ProjectDot color={project.color} className="size-2 rounded-full" />
              <span className="max-w-52 truncate">{project.name}</span>
            </>
          ),
          label: "Change the project",
          clear: "Remove the project",
        }
      : null,
    priority: priority
      ? {
          look: "bg-danger-soft text-danger-ink",
          content: (
            <>
              <priority.icon />
              {priority.label}
            </>
          ),
          label: "Change the priority",
          clear: "Remove the priority",
        }
      : null,
  };
  const empty: Record<TokenKind, ReactNode> = {
    date: <><Calendar />Date</>,
    project: <><Folder />Project</>,
    priority: <><Flag />Priority</>,
  };

  const pickers: Record<TokenKind, () => ReactNode> = {
    date: () => (
      <>
        <DatePanel
          value={date}
          onSelect={(next) => {
            if (next) pickDate({ date: next });
            else clear("date");
            close();
          }}
        />
        <div className="mt-1.5 flex items-center gap-2 border-t border-border px-1 pt-2 pb-0.5">
          <TimePicker value={time} onChange={(next) => pickDate({ time: next })} aria-label="Time" className="w-32" />
          <Select
            value={repeat ?? NEVER}
            onValueChange={(next) => pickDate({ repeat: next === NEVER ? null : next })}
          >
            <SelectTrigger aria-label="Repeats" size="sm" className="min-w-0 flex-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {repeat && !REPEATS.some((r) => r.value === repeat) && (
                <SelectItem value={repeat}>{describeRRule(repeat).replace(/^./, (c) => c.toUpperCase())}</SelectItem>
              )}
              {REPEATS.map((r) => (
                <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </>
    ),
    project: () => (
      <ProjectPicker
        projects={projects}
        value={meaning.projectId}
        clearable
        onSelect={(id) => {
          if (id) pick({ projectId: id });
          else clear("project");
          close();
        }}
      />
    ),
    priority: () => (
      <PopoverRows className="w-44">
        {PRIORITIES.map(({ value, label, icon: Icon, color }) => (
          <PopoverRow
            key={value}
            icon={<Icon className={color} />}
            checked={value === (meaning.priority ?? "none")}
            onClick={() => {
              if (value === "none") clear("priority");
              else pick({ priority: value as NonNullable<Meaning["priority"]> });
              close();
            }}
          >
            {label}
          </PopoverRow>
        ))}
      </PopoverRows>
    ),
  };

  const shown = KINDS.filter((kind) => chips[kind] || offer.includes(kind));
  if (shown.length === 0 && !more) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {shown.map((kind) => {
        const chip = chips[kind];
        return (
          <Popover key={kind} open={open === kind} onOpenChange={(next) => !next && close()}>
            <PopoverAnchor asChild>
              <span
                className={cn(
                  "motion-mark inline-flex h-7 min-w-0 items-center rounded-full text-xs font-medium [&_svg]:size-3.5 [&_svg]:shrink-0",
                  chip?.look ?? "bg-track text-ink-2",
                )}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-label={chip ? undefined : `Add a ${kind}`}
                    title={chip?.label}
                    onClick={(e) => {
                      // Radix would open it before there is room
                      e.preventDefault();
                      if (open === kind) close();
                      else void show(kind, e.currentTarget);
                    }}
                    className={cn(
                      "flex h-full min-w-0 items-center gap-1.5 rounded-full pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      chip ? "pr-1" : "pr-2.5 hover:text-foreground",
                    )}
                  >
                    {chip?.content ?? empty[kind]}
                  </button>
                </PopoverTrigger>
                {chip && (
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-label={chip.clear}
                    onClick={() => {
                      clear(kind);
                      onDone();
                    }}
                    className="mr-1 grid size-5 shrink-0 place-items-center rounded-full opacity-75 outline-none hover:bg-current/10 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3!" />
                  </button>
                )}
              </span>
            </PopoverAnchor>
            <PopoverContent
              align="start"
              className="w-auto p-1.5"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                onDone();
              }}
            >
              {pickers[kind]()}
            </PopoverContent>
          </Popover>
        );
      })}
      {more}
    </div>
  );
}
