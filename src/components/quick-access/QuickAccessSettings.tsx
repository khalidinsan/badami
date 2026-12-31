import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, CornerDownLeft, Keyboard, Zap } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { cn } from "@/lib/utils";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { useSettingAction } from "@/components/settings/useSettingAction";
import { useSaved } from "@/components/settings/useSaved";
import { Button } from "@/components/ui/button";
import { Collapse } from "@/components/ui/motion";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { errorText } from "@/lib/errors";
import { PermissionSteps } from "./PermissionSteps";
import { quickAccess, type EnterAction, type Status } from "./api";
import { ShortcutRecorder } from "./ShortcutRecorder";

export function QuickAccessSettings() {
  const { isActive } = useTabActive();
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [shortcutError, setShortcutError] = useState("");
  const [recording, setRecording] = useState(false);
  const enabled = useSettingAction();
  const shortcutSaved = useSaved();
  const enter = useSettingAction();

  const load = () =>
    quickAccess.status().then((next) => {
      setStatus(next);
      setLoadError(null);
    }, setLoadError);
  // Again on every visit: the permission can be changed outside Badami
  useEffect(() => {
    if (isActive) void load();
  }, [isActive]);

  if (loadError) return <ErrorState title="Couldn't load the Quick Access settings" error={loadError} onRetry={load} />;
  if (!status) return <LoadingState label="Loading the settings" />;

  const canType = status.typing !== "unsupported";
  const shortcutProblem = recording ? null : shortcutError || status.problem;

  return (
    <>
      <SettingsSection
        title="Quick Access"
        desc="Find a login from any app"
      >
        <SettingsRow
          label="Quick Access"
          desc="Opens over the app you are using"
          icon={Zap}
          htmlFor="quick-access-enabled"
          {...enabled.row}
        >
          <Switch
            id="quick-access-enabled"
            checked={status.enabled}
            disabled={enabled.running}
            onCheckedChange={(on) =>
              void enabled.run(on ? "Couldn't turn it on" : "Couldn't turn it off", async () =>
                setStatus(await quickAccess.setEnabled(on)),
              )
            }
          />
        </SettingsRow>
        <Collapse open={status.enabled} className="-mt-4">
          <div className="space-y-4 pt-4">
            <SettingsRow
              label="Shortcut"
              desc={recording ? "Esc keeps the old one" : "Works while Badami is in the background"}
              icon={Keyboard}
              saved={shortcutSaved.saved}
              failure={shortcutProblem ? { text: shortcutProblem } : null}
            >
              <ShortcutRecorder
                name="Quick Access"
                shortcut={status.shortcut}
                setShortcut={quickAccess.setShortcut}
                pauseShortcut={quickAccess.pauseShortcut}
                onRecording={setRecording}
                onError={setShortcutError}
                onSaved={(next) => {
                  setStatus(next);
                  shortcutSaved.markSaved();
                }}
              />
            </SettingsRow>
            <SettingsRow
              label="Return key"
              desc="With the chosen login"
              icon={CornerDownLeft}
              htmlFor="quick-access-enter"
              {...enter.row}
            >
              {canType ? (
                <Select value={status.enter} onValueChange={(value) =>
                    void enter.run("Couldn't save it", async () => setStatus(await quickAccess.setEnter(value as EnterAction)))
                  }>
                  <SelectTrigger id="quick-access-enter" className="w-60">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="fill">Type username and password</SelectItem>
                    <SelectItem value="password">Type password only</SelectItem>
                    <SelectItem value="copyPassword">Copy password</SelectItem>
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-[13px] text-ink-2">Copies the password</span>
              )}
            </SettingsRow>
          </div>
        </Collapse>
      </SettingsSection>

      {status.enabled && status.typing === "permission" && (
        <SettingsSection
          title="Allow typing"
          desc="macOS asks for this once. Copying works without it."
        >
          <PermissionSteps
            lastStep="Come back here. Badami notices it by itself"
            onAllowed={() => void load()}
          />
        </SettingsSection>
      )}
      {status.enabled && status.typing === "ready" && <TypingTest sample={status.sample} />}
    </>
  );
}

type Outcome = { tone: "success" | "danger"; text: string };

/** Types a harmless text here, the same way as a password. */
function TypingTest({ sample }: { sample: string }) {
  const [text, setText] = useState("");
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const run = async () => {
    setText("");
    setOutcome(null);
    setRunning(true);
    input.current?.focus();
    try {
      await quickAccess.test();
      // The last keys are still on their way
      await new Promise((resolve) => setTimeout(resolve, 300));
      setOutcome(
        input.current?.value === sample
          ? { tone: "success", text: "Typing works" }
          : { tone: "danger", text: "The text didn't arrive as it was sent. Use copy instead, and check the permission." },
      );
    } catch (err) {
      setOutcome({ tone: "danger", text: errorText(err) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <SettingsSection title="Try it" desc="Badami types a sample text into this field, not one of your passwords">
      <div className="flex items-center gap-2">
        <Input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Test field"
          placeholder="The text appears here"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <Button variant="secondary" loading={running} onClick={() => void run()}>
          {running ? "Typing" : "Type sample"}
        </Button>
      </div>
      <Collapse open={!!outcome} className="-mt-4">
        <p
          role={outcome?.tone === "danger" ? "alert" : "status"}
          className={cn("flex items-start gap-1.5 pt-2.5 text-xs font-medium", outcome?.tone === "danger" ? "text-danger-ink" : "text-success-ink")}
        >
          {outcome?.tone === "danger" ? <CircleAlert className="size-4 shrink-0" /> : <Check className="motion-mark size-4 shrink-0" />}
          {outcome?.text}
        </p>
      </Collapse>
    </SettingsSection>
  );
}
