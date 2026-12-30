import { useState } from "react";
import dayjs from "dayjs";
import { Bell, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { formatDateTime } from "@/lib/dateUtils";
import type { ReminderRow } from "@/types/db";
import { PropertyRow } from "./PropertyRow";

interface ReminderPickerProps {
  reminders: ReminderRow[];
  /** Both resolve to false when nothing was saved */
  onAdd: (remindAt: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

export function ReminderPicker({ reminders, onAdd, onDelete }: ReminderPickerProps) {
  const [adding, setAdding] = useState(false);
  const [dateVal, setDateVal] = useState("");
  const [timeVal, setTimeVal] = useState("");

  const [busy, setBusy] = useState(false);

  const remindAt = dateVal ? dayjs(`${dateVal}T${timeVal || "09:00"}`) : null;
  const isPast = remindAt !== null && !remindAt.isAfter(dayjs());

  const reset = () => {
    setDateVal("");
    setTimeVal("");
    setAdding(false);
  };

  const run = async (action: () => Promise<boolean>) => {
    if (busy) return false;
    setBusy(true);
    const ok = await action();
    setBusy(false);
    return ok;
  };

  const handleAdd = async () => {
    if (!remindAt || isPast) return;
    if (await run(() => onAdd(remindAt.toISOString()))) reset();
  };

  return (
    <PropertyRow icon={Bell} label={reminders.length > 1 ? "Reminders" : "Reminder"}>
      {reminders.map((r) => (
        <div key={r.id} className="flex h-8 items-center gap-1 rounded-lg pl-2 text-[13px] font-medium hover:bg-well">
          <span className="min-w-0 flex-1 truncate">
            {formatDateTime(r.remind_at)}
            {r.is_sent ? " (sent)" : ""}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Delete reminder"
            disabled={busy}
            onClick={() => run(() => onDelete(r.id))}
          >
            <X />
          </Button>
        </div>
      ))}

      {adding ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 rounded-xl bg-well p-2.5">
          <DatePicker
            value={dateVal || null}
            onChange={(date) => setDateVal(date ?? "")}
            className="h-8 rounded-lg bg-card"
            clearable={false}
          />
          <Input
            type="time"
            aria-label="Reminder time"
            value={timeVal || "09:00"}
            onChange={(e) => setTimeVal(e.target.value)}
            className="h-8 w-28 rounded-lg text-xs md:text-xs dark:[color-scheme:dark]"
          />
          <div className="flex gap-1.5">
            <Button size="sm" variant="secondary" disabled={!remindAt || isPast} loading={busy} onClick={handleAdd}>
              {busy ? "Saving" : "Add"}
            </Button>
            <Button size="sm" variant="ghost" onClick={reset}>
              Cancel
            </Button>
          </div>
          {!remindAt && <p className="w-full text-xs text-muted-foreground">Pick a date first.</p>}
          {isPast && <p className="w-full text-xs text-danger-ink">Choose a time in the future.</p>}
        </div>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="rounded-lg px-2 has-[>svg]:px-2 text-muted-foreground"
          onClick={() => setAdding(true)}
        >
          <Plus className="size-3.5" />
          Add reminder
        </Button>
      )}
    </PropertyRow>
  );
}
