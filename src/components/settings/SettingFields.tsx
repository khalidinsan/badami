import { useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/stores/settingsStore";
import { SettingsRow } from "./SettingsSection";
import { useSaved } from "./useSaved";

interface FieldProps {
  settingKey: string;
  label: string;
  desc?: string;
  icon?: LucideIcon;
}

/**
 * Keep what is typed local and save on blur or Enter. `parse` returns the value
 * to store, or null to go back to the stored one.
 */
function useDraft(settingKey: string, defaultValue: string, parse: (text: string) => string | null) {
  const stored = useSettingsStore((s) => s.settings[settingKey] ?? defaultValue);
  const [draft, setDraft] = useState(stored);
  const { saved, markSaved } = useSaved();
  const cancelled = useRef(false);
  useEffect(() => setDraft(stored), [stored]);

  const field = {
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    onBlur: () => {
      const value = cancelled.current ? null : parse(draft.trim());
      cancelled.current = false;
      setDraft(value ?? stored);
      if (value === null || value === stored) return;
      void useSettingsStore
        .getState()
        .saveSetting(settingKey, value)
        .then((ok) => {
          if (ok) markSaved();
          else setDraft(stored);
        });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      cancelled.current = e.key === "Escape";
      e.currentTarget.blur();
    },
  };
  return { field, saved };
}

export function NumberSetting({
  settingKey,
  label,
  desc,
  icon,
  unit,
  min,
  max,
  defaultValue,
}: FieldProps & { unit?: string; min: number; max: number; defaultValue: number }) {
  const { field, saved } = useDraft(settingKey, String(defaultValue), (text) => {
    const number = Math.round(Number(text));
    if (!text || !Number.isFinite(number)) return null;
    return String(Math.min(max, Math.max(min, number)));
  });
  const range = `${min} to ${max}${unit ? ` ${unit}` : ""}`;
  return (
    <SettingsRow label={label} desc={desc ? `${desc}, ${range}` : range} icon={icon} htmlFor={settingKey} saved={saved}>
      <Input {...field} id={settingKey} type="number" min={min} max={max} className="w-20 text-center" />
    </SettingsRow>
  );
}

export function TextSetting({
  settingKey,
  label,
  desc,
  icon,
  defaultValue,
}: FieldProps & { defaultValue: string }) {
  const { field, saved } = useDraft(settingKey, defaultValue, (text) => text || defaultValue);
  return (
    <SettingsRow label={label} desc={desc} icon={icon} htmlFor={settingKey} saved={saved}>
      <Input {...field} id={settingKey} placeholder={defaultValue} className="w-44" />
    </SettingsRow>
  );
}

export function SwitchSetting({
  settingKey,
  label,
  desc,
  icon,
  defaultValue,
}: FieldProps & { defaultValue: boolean }) {
  const checked = useSettingsStore((s) => (s.settings[settingKey] ?? String(defaultValue)) === "true");
  const { saved, markSaved } = useSaved();
  const change = async (on: boolean) => {
    if (await useSettingsStore.getState().saveSetting(settingKey, String(on))) markSaved();
  };
  return (
    <SettingsRow label={label} desc={desc} icon={icon} htmlFor={settingKey} saved={saved}>
      <Switch id={settingKey} checked={checked} onCheckedChange={(on) => void change(on)} />
    </SettingsRow>
  );
}
