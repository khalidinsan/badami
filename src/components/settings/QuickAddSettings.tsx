import { useEffect, useState } from "react";
import { HardDrive, Keyboard, SquarePlus } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { ShortcutRecorder } from "@/components/quick-access/ShortcutRecorder";
import { formatSize, plural } from "@/components/server/files/format";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
import { useSettingAction } from "@/components/settings/useSettingAction";
import { Collapse } from "@/components/ui/motion";
import { Switch } from "@/components/ui/switch";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { errorText } from "@/lib/errors";
import { quickAddWindow, type QuickAddStatus } from "@/lib/quickAdd/window";
import { storedFilesUsage } from "@/lib/storedFiles";

export function QuickAddSettings() {
  const { isActive } = useTabActive();
  const [status, setStatus] = useState<QuickAddStatus | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [shortcutError, setShortcutError] = useState("");
  const [recording, setRecording] = useState(false);
  const enabled = useSettingAction();
  const shortcutSaved = useSaved();

  const load = () =>
    quickAddWindow.status().then((next) => {
      setStatus(next);
      setLoadError(null);
    }, setLoadError);
  // Again on every visit: another app can take the shortcut
  useEffect(() => {
    if (isActive) void load();
  }, [isActive]);

  if (loadError) return <ErrorState title="Couldn't load the Quick add settings" error={loadError} onRetry={load} />;
  if (!status) return <LoadingState label="Loading the settings" />;

  const shortcutProblem = recording ? null : shortcutError || status.problem;

  return (
    <SettingsSection title="Quick add" desc="Write down a task, or keep something for later, from any app">
      <SettingsRow
        label="Quick add"
        desc="Opens over the app you are using"
        icon={SquarePlus}
        htmlFor="quick-add-enabled"
        {...enabled.row}
      >
        <Switch
          id="quick-add-enabled"
          checked={status.enabled}
          disabled={enabled.running}
          onCheckedChange={(on) =>
            void enabled.run(on ? "Couldn't turn it on" : "Couldn't turn it off", async () =>
              setStatus(await quickAddWindow.setEnabled(on)),
            )
          }
        />
      </SettingsRow>
      <Collapse open={status.enabled} className="-mt-4">
        <div className="pt-4">
          <SettingsRow
            label="Shortcut"
            desc={recording ? "Esc keeps the old one" : "Works while Badami is in the background"}
            icon={Keyboard}
            saved={shortcutSaved.saved}
            failure={shortcutProblem ? { text: shortcutProblem } : null}
          >
            <ShortcutRecorder
              name="Quick add"
              shortcut={status.shortcut}
              setShortcut={quickAddWindow.setShortcut}
              pauseShortcut={quickAddWindow.pauseShortcut}
              onRecording={setRecording}
              onError={setShortcutError}
              onSaved={(next) => {
                setStatus(next);
                shortcutSaved.markSaved();
              }}
            />
          </SettingsRow>
        </div>
      </Collapse>
      <SpaceUsed />
    </SettingsSection>
  );
}

function SpaceUsed() {
  const { isActive } = useTabActive();
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof storedFilesUsage>> | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = () =>
    storedFilesUsage().then((next) => {
      setUsage(next);
      setError(null);
    }, setError);
  useEffect(() => {
    if (isActive) void load();
  }, [isActive]);

  return (
    <SettingsRow
      label="Space used"
      desc="Pictures and files you add stay on this computer and don't sync"
      icon={HardDrive}
      failure={error ? { text: `Couldn't read the files. ${errorText(error)}`, retry: () => void load() } : null}
    >
      {usage && !error && (
        <span className="text-[13px] text-ink-2 tabular-nums">
          {usage.count === 0
            ? "No files yet"
            : `${formatSize(usage.bytes).replace(".0 ", " ")} in ${plural(usage.count, "file")}`}
        </span>
      )}
    </SettingsRow>
  );
}
