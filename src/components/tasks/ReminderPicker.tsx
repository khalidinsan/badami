import { useState } from "react";
import dayjs from "dayjs";
import { AnimatePresence } from "framer-motion";
import { Bell, BellOff, CalendarClock, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { ListRow, StepSlide } from "@/components/ui/motion";
import { PopoverLabel, PopoverRow, PopoverRows, PopoverSeparator } from "@/components/ui/popover";
import { DateTimeForm } from "@/components/ui/time-picker";
import * as reminderQueries from "@/db/queries/reminders";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import type { ReminderRow, TaskRow } from "@/types/db";
import { PropertyRow, ValuePopover, type ValueLook } from "./PropertyRow";
import { dayLabel } from "./taskDisplay";

const BEFORE = [
  { minutes: 0, label: "On time" },
  { minutes: 15, label: "15 min before" },
  { minutes: 30, label: "30 min before" },
  { minutes: 60, label: "1 hour before" },
  { minutes: 1440, label: "1 day before" },
];

type Due = Pick<TaskRow, "due_date" | "due_time">;
const dueAt = ({ due_date, due_time }: Due) => (due_date && due_time ? dayjs(`${due_date}T${due_time}`) : null);
const moment = (at: dayjs.Dayjs) => `${dayLabel(at.format("YYYY-MM-DD"))} ${at.format("HH:mm")}`;

/** "15 min before" for a reminder close to the due time, and its moment. */
export function reminderText(remindAt: string, task: Due): { label: string; when: string | null } {
  const at = dayjs(remindAt);
  const minutes = dueAt(task)?.diff(at, "minute");
  if (minutes === undefined || minutes < 0) return { label: moment(at), when: null };
  const label = BEFORE.find((b) => b.minutes === minutes)?.label ?? (minutes < 60 ? `${minutes} min before` : null);
  return label ? { label, when: moment(at) } : { label: moment(at), when: null };
}

async function addReminder(taskId: string, at: dayjs.Dayjs) {
  try {
    await reminderQueries.createReminder({ task_id: taskId, remind_at: at.toISOString() });
    emitDataChanged("tasks", taskId);
  } catch (err) {
    toastError("Couldn't add the reminder", err, () => void addReminder(taskId, at));
  }
}

async function removeReminder(reminder: ReminderRow) {
  const restore = async () => {
    try {
      await reminderQueries.restoreReminder(reminder);
      emitDataChanged("tasks", reminder.task_id);
    } catch (err) {
      toastError("Couldn't put the reminder back", err, () => void restore());
    }
  };
  try {
    await reminderQueries.deleteReminder(reminder.id);
    emitDataChanged("tasks", reminder.task_id);
    toast.success("Reminder removed", {
      description: `It was ${moment(dayjs(reminder.remind_at)).replace(/^(T|Y)/, (c) => c.toLowerCase())}`,
      icon: <BellOff />,
      action: { label: "Undo", onClick: () => void restore() },
    });
  } catch (err) {
    toastError("Couldn't remove the reminder", err);
  }
}

/** The reminders of a task, and new ones. The screen around it refreshes with the task. */
export function ReminderPanel({
  task,
  reminders,
  onClose,
}: {
  task: TaskRow;
  reminders: ReminderRow[];
  onClose: () => void;
}) {
  const due = dueAt(task);
  // Without a due time there is nothing to count back from
  const [picking, setPicking] = useState(!due && reminders.length === 0);
  const add = (at: dayjs.Dayjs) => {
    onClose();
    void addReminder(task.id, at);
  };
  const isSet = (at: dayjs.Dayjs) => reminders.some((r) => dayjs(r.remind_at).isSame(at, "minute"));

  return (
    <StepSlide step={picking ? 1 : 0}>
      {picking ? (
        <div className="w-[276px]">
          {due || reminders.length > 0 ? (
            <PopoverRows>
              <PopoverRow icon={ChevronLeft} onClick={() => setPicking(false)}>
                Pick a date and time
              </PopoverRow>
              <PopoverSeparator />
            </PopoverRows>
          ) : (
            <PopoverLabel>Pick a date and time</PopoverLabel>
          )}
          <DateTimeForm
            submitLabel="Add reminder"
            initialDate={task.due_date && task.due_date > dayjs().format("YYYY-MM-DD") ? task.due_date : undefined}
            onSubmit={(date, time) => add(dayjs(`${date}T${time}`))}
            onCancel={() => (due || reminders.length > 0 ? setPicking(false) : onClose())}
          />
        </div>
      ) : (
        <PopoverRows className="w-[276px]">
          {reminders.length > 0 && (
            <>
              <PopoverLabel>Set</PopoverLabel>
              <AnimatePresence initial={false}>
                {reminders.map((r) => {
                  const { label, when } = reminderText(r.remind_at, task);
                  return (
                    <ListRow key={r.id}>
                      <div className="flex min-h-[34px] items-center gap-2.5 pr-1 pl-2.5 text-[13px] font-medium">
                        <Bell className="size-4 shrink-0 text-ink-2" />
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                          {r.is_sent ? "Sent" : when}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove reminder: ${label}`}
                          onClick={() => void removeReminder(r)}
                          className="grid size-7 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    </ListRow>
                  );
                })}
              </AnimatePresence>
              <PopoverSeparator />
            </>
          )}
          {due && (
            <>
              <PopoverLabel>Add a reminder</PopoverLabel>
              {BEFORE.map(({ minutes, label }) => {
                const at = due.subtract(minutes, "minute");
                if (isSet(at)) return null;
                const passed = !at.isAfter(dayjs());
                return (
                  <PopoverRow
                    key={minutes}
                    icon={Bell}
                    value={passed ? "Passed" : at.isSame(due, "day") ? at.format("HH:mm") : moment(at)}
                    disabled={passed}
                    onClick={() => add(at)}
                  >
                    {label}
                  </PopoverRow>
                );
              })}
              <PopoverSeparator />
            </>
          )}
          <PopoverRow icon={CalendarClock} onClick={() => setPicking(true)}>
            <span className="flex items-center justify-between gap-2">
              Pick a date and time
              <ChevronRight className="size-3.5 text-muted-foreground" />
            </span>
          </PopoverRow>
        </PopoverRows>
      )}
    </StepSlide>
  );
}

interface RemindersProps {
  task: TaskRow;
  reminders: ReminderRow[];
}

/** The next reminder, and the list behind it */
export function ReminderValue({ task, reminders, look = "row" }: RemindersProps & { look?: ValueLook }) {
  // The next one says the most
  const shown = reminders.find((r) => !r.is_sent) ?? reminders[0];
  const text = shown && reminderText(shown.remind_at, task);
  return (
    <ValuePopover
      look={look}
      arrow={false}
      height={340}
      label={text ? `Reminder: ${text.label}` : "Add a reminder"}
      isEmpty={!text}
      picker={(close) => <ReminderPanel task={task} reminders={reminders} onClose={close} />}
    >
      {look === "chip" && <Bell />}
      <span className="truncate">{text?.label ?? (look === "chip" ? "Reminder" : "No reminder")}</span>
      {text && look === "row" && (
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
          {shown.is_sent ? "sent" : text.when}
          {reminders.length > 1 && ` and ${reminders.length - 1} more`}
        </span>
      )}
      {look === "row" && <Plus aria-hidden className="ml-auto size-3.5! text-ink-2" />}
    </ValuePopover>
  );
}

export function ReminderPicker(props: RemindersProps) {
  return (
    <PropertyRow icon={Bell} label={props.reminders.length > 1 ? "Reminders" : "Reminder"}>
      <ReminderValue {...props} />
    </PropertyRow>
  );
}
