import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/stores/settingsStore";
import { SettingsRow } from "./SettingsSection";

interface FieldProps {
  settingKey: string;
  label: string;
  desc?: string;
}

/**
 * Keep what is typed local and save on blur or Enter. `parse` returns the value
 * to store, or null to go back to the saved one.
 */
function useDraft(settingKey: string, defaultValue: string, parse: (text: string) => string | null) {
  const saved = useSettingsStore((s) => s.settings[settingKey] ?? defaultValue);
  const [draft, setDraft] = useState(saved);
  const cancelled = useRef(false);
  useEffect(() => setDraft(saved), [saved]);

  return {
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    onBlur: () => {
      const value = cancelled.current ? null : parse(draft.trim());
      cancelled.current = false;
      setDraft(value ?? saved);
      if (value === null || value === saved) return;
      void useSettingsStore
        .getState()
        .saveSetting(settingKey, value)
        .then((ok) => {
          if (!ok) setDraft(saved);
        });
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      cancelled.current = e.key === "Escape";
      e.currentTarget.blur();
    },
  };
}

export function NumberSetting({
  settingKey,
  label,
  desc,
  min,
  max,
  defaultValue,
}: FieldProps & { min: number; max: number; defaultValue: number }) {
  const field = useDraft(settingKey, String(defaultValue), (text) => {
    const number = Math.round(Number(text));
    if (!text || !Number.isFinite(number)) return null;
    return String(Math.min(max, Math.max(min, number)));
  });
  return (
    <SettingsRow label={label} desc={desc ?? `${min} to ${max}`} htmlFor={settingKey}>
      <Input {...field} id={settingKey} type="number" min={min} max={max} className="w-20 text-center" />
    </SettingsRow>
  );
}

export function TextSetting({
  settingKey,
  label,
  desc,
  defaultValue,
}: FieldProps & { defaultValue: string }) {
  const field = useDraft(settingKey, defaultValue, (text) => text || defaultValue);
  return (
    <SettingsRow label={label} desc={desc} htmlFor={settingKey}>
      <Input {...field} id={settingKey} placeholder={defaultValue} className="w-48" />
    </SettingsRow>
  );
}

export function SwitchSetting({
  settingKey,
  label,
  desc,
  defaultValue,
}: FieldProps & { defaultValue: boolean }) {
  const checked = useSettingsStore((s) => (s.settings[settingKey] ?? String(defaultValue)) === "true");
  return (
    <SettingsRow label={label} desc={desc} htmlFor={settingKey}>
      <Switch
        id={settingKey}
        checked={checked}
        onCheckedChange={(on) => void useSettingsStore.getState().saveSetting(settingKey, String(on))}
      />
    </SettingsRow>
  );
}
