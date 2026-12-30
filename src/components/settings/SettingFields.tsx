import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/stores/settingsStore";
import { SettingsRow } from "./SettingsSection";
import { useSettingAction } from "./useSettingAction";

interface FieldProps {
  settingKey: string;
  label: string;
  desc?: string;
  icon?: LucideIcon;
  indent?: boolean;
}

const NOT_SAVED = "Couldn't save it";
/** Holding a button changes the number many times a second */
const SAVE_AFTER_MS = 400;

const useStored = (key: string, defaultValue: string) => useSettingsStore((s) => s.settings[key] ?? defaultValue);
const store = (key: string, value: string) => useSettingsStore.getState().setSetting(key, value);

export function NumberSetting({
  settingKey,
  label,
  desc,
  icon,
  indent,
  unit,
  units,
  min,
  max,
  defaultValue,
}: FieldProps & {
  /** Short, in the field: "min" */
  unit?: string;
  /** In the words below the name: "minutes" */
  units?: string;
  min: number;
  max: number;
  defaultValue: number;
}) {
  const stored = Number(useStored(settingKey, String(defaultValue)));
  const [value, setValue] = useState(stored);
  const [invalid, setInvalid] = useState(false);
  const { row, run } = useSettingAction();
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; save: () => void }>(undefined);
  useEffect(() => setValue(stored), [stored]);
  // Leaving the page saves at once
  useEffect(
    () => () => {
      if (!waiting.current) return;
      clearTimeout(waiting.current.timer);
      waiting.current.save();
    },
    [],
  );

  const change = (next: number) => {
    setValue(next);
    clearTimeout(waiting.current?.timer);
    const save = () => {
      waiting.current = undefined;
      void run(NOT_SAVED, () => store(settingKey, String(next))).then(() =>
        // Back to what is stored when it failed
        setValue((shown) => (waiting.current ? shown : Number(useSettingsStore.getState().getSetting(settingKey, String(defaultValue))))),
      );
    };
    waiting.current = { timer: setTimeout(save, SAVE_AFTER_MS), save };
  };

  const range = `${min} to ${max}${units ? ` ${units}` : ""}`;
  return (
    <SettingsRow
      label={label}
      desc={desc ? `${desc}, ${range}` : range}
      icon={icon}
      indent={indent}
      htmlFor={settingKey}
      {...row}
      {...(invalid && { failure: { text: `Use ${range}` } })}
    >
      <NumberField id={settingKey} value={value} onChange={change} onInvalid={setInvalid} min={min} max={max} unit={unit} />
    </SettingsRow>
  );
}

/** Saves on blur or Enter. Escape goes back to what is stored. */
export function TextSetting({ settingKey, label, desc, icon, defaultValue }: FieldProps & { defaultValue: string }) {
  const stored = useStored(settingKey, defaultValue);
  const [draft, setDraft] = useState(stored);
  const { row, run } = useSettingAction();
  const cancelled = useRef(false);
  useEffect(() => setDraft(stored), [stored]);

  const save = async () => {
    const value = cancelled.current ? stored : draft.trim() || defaultValue;
    cancelled.current = false;
    setDraft(value);
    if (value === stored) return;
    await run(NOT_SAVED, () => store(settingKey, value));
    setDraft(useSettingsStore.getState().getSetting(settingKey, defaultValue));
  };
  return (
    <SettingsRow label={label} desc={desc} icon={icon} htmlFor={settingKey} {...row}>
      <Input
        id={settingKey}
        value={draft}
        placeholder={defaultValue}
        className="w-44"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== "Escape") return;
          cancelled.current = e.key === "Escape";
          e.currentTarget.blur();
        }}
      />
    </SettingsRow>
  );
}

export function SwitchSetting({ settingKey, label, desc, icon, defaultValue }: FieldProps & { defaultValue: boolean }) {
  const checked = useStored(settingKey, String(defaultValue)) === "true";
  const { row, run } = useSettingAction();
  return (
    <SettingsRow label={label} desc={desc} icon={icon} htmlFor={settingKey} {...row}>
      <Switch
        id={settingKey}
        checked={checked}
        onCheckedChange={(on) => void run(on ? "Couldn't turn it on" : "Couldn't turn it off", () => store(settingKey, String(on)))}
      />
    </SettingsRow>
  );
}
