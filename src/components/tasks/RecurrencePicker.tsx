import { Repeat } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { describeRRule, toPreset } from "@/lib/recurrence";
import { PropertyRow, quietControl } from "./PropertyRow";

interface RecurrencePickerProps {
  value: string | null;
  onChange: (rule: string | null) => void;
}

const PRESETS = [
  { value: "__none__", label: "Doesn't repeat" },
  { value: "RRULE:FREQ=DAILY", label: "Every day" },
  { value: "RRULE:FREQ=WEEKLY", label: "Every week" },
  { value: "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", label: "Weekdays" },
  { value: "RRULE:FREQ=MONTHLY", label: "Every month" },
];

export function RecurrencePicker({ value, onChange }: RecurrencePickerProps) {
  const currentPreset = PRESETS.find((p) => p.value === (value ? toPreset(value) : "__none__"));

  return (
    <PropertyRow icon={Repeat} label="Repeats">
      <Select
        value={currentPreset?.value ?? "__custom__"}
        onValueChange={(v) => {
          if (v === "__none__") onChange(null);
          else onChange(v);
        }}
      >
        <SelectTrigger size="sm" aria-label="Repeats" className={quietControl}>
          <SelectValue placeholder="Doesn't repeat">
            {currentPreset?.label ?? describeRRule(value!)}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {PRESETS.map((p) => (
            <SelectItem key={p.value} value={p.value}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </PropertyRow>
  );
}
