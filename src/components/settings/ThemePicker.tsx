import { Check } from "lucide-react";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { SavedMark } from "@/components/ui/motion";
import { useSaved } from "@/components/settings/useSaved";
import { saveTheme } from "@/lib/appSettings";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settingsStore";

// Real colours, not tokens: each picture shows its own theme, whichever one is on.
const THEMES = [
  {
    value: "light",
    label: "Light",
    page: "bg-[#e8effc]",
    side: "bg-[#f8faff]",
    card: "bg-white",
  },
  {
    value: "dark",
    label: "Dark",
    page: "bg-[#070d1c]",
    side: "bg-[#0d1730]",
    card: "bg-[#18243f]",
  },
  {
    value: "system",
    label: "Match the system",
    page: "bg-[linear-gradient(100deg,#e8effc_50%,#070d1c_50%)]",
    side: "bg-[#f8faff]",
    card: "bg-[linear-gradient(100deg,#ffffff_38%,#18243f_38%)]",
  },
];

export function ThemePicker() {
  const theme = useSettingsStore((s) => s.settings.app_theme ?? "dark");
  const { saved, markSaved } = useSaved();

  const change = (next: string) => {
    saveTheme(next).then(markSaved, (err) =>
      toastError("Couldn't save the setting", err, () => change(next)),
    );
  };

  return (
    <SettingsSection title="Appearance" actions={<SavedMark saved={saved} />}>
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-4">
        {THEMES.map((option) => {
          const selected = theme === option.value;
          return (
            <label key={option.value} className="group relative min-w-0 cursor-pointer text-center">
              <input
                type="radio"
                name="app-theme"
                value={option.value}
                checked={selected}
                onChange={() => change(option.value)}
                className="peer sr-only"
              />
              <span
                aria-hidden
                className={cn(
                  "flex h-[92px] overflow-hidden rounded-xl ring-offset-2 ring-offset-card transition-[scale,box-shadow] duration-200 ease-out-quint group-active:scale-[0.98] peer-focus-visible:ring-4 peer-focus-visible:ring-ring/50",
                  option.page,
                  selected ? "ring-2 ring-primary" : "ring-1 ring-border",
                )}
              >
                <span className={cn("w-1/4 shrink-0", option.side)} />
                <span className="flex flex-1 flex-col gap-1.5 p-3">
                  <span className={cn("flex-2 rounded-md", option.card)} />
                  <span className={cn("flex-3 rounded-md", option.card)} />
                </span>
              </span>
              <span
                className={cn(
                  "mt-2 block text-[13px]",
                  selected ? "font-semibold text-blue-ink" : "text-ink-2",
                )}
              >
                {selected && <Check key="check" className="motion-mark mr-1 inline size-3.5" aria-hidden />}
                {option.label}
              </span>
            </label>
          );
        })}
      </div>
    </SettingsSection>
  );
}
