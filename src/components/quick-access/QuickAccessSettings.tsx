import { useEffect, useRef, useState } from "react";
import { CornerDownLeft, FlaskConical, Keyboard, PanelTopOpen, ShieldCheck } from "lucide-react";
import { useTabActive } from "@/components/layout/TabActive";
import { Notice } from "@/components/settings/Notice";
import { SettingsRow, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { errorText, toastError } from "@/lib/errors";
import { PermissionSteps } from "./PermissionSteps";
import { quickAccess, type EnterAction, type Status } from "./api";
import { ShortcutRecorder } from "./ShortcutRecorder";

export function QuickAccessSettings() {
  const { isActive } = useTabActive();
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [shortcutError, setShortcutError] = useState("");
  const [switching, setSwitching] = useState(false);
  const shortcutSaved = useSaved();
  const enterSaved = useSaved();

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

  const turn = async (on: boolean) => {
    setSwitching(true);
    try {
      setStatus(await quickAccess.setEnabled(on));
    } catch (err) {
      toastError(on ? "Couldn't turn on Quick Access" : "Couldn't turn off Quick Access", err);
    } finally {
      setSwitching(false);
    }
  };
  const changeEnter = async (action: EnterAction) => {
    try {
      setStatus(await quickAccess.setEnter(action));
      enterSaved.markSaved();
    } catch (err) {
      toastError("Couldn't save the setting", err);
    }
  };

  return (
    <>
      <SettingsSection
        title="Quick Access"
        icon={Keyboard}
        desc="Find a login from any app, without opening Badami"
      >
        <SettingsRow
          label="Quick Access"
          desc="Opens over the app you are using"
          icon={PanelTopOpen}
          htmlFor="quick-access-enabled"
        >
          <Switch
            id="quick-access-enabled"
            checked={status.enabled}
            disabled={switching}
            onCheckedChange={(on) => void turn(on)}
          />
        </SettingsRow>
        {status.enabled && (
          <>
            <SettingsRow
              label="Shortcut"
              desc="Works while Badami is in the background"
              icon={Keyboard}
              saved={shortcutSaved.saved}
            >
              <ShortcutRecorder
                shortcut={status.shortcut}
                onError={setShortcutError}
                onSaved={(next) => {
                  setStatus(next);
                  shortcutSaved.markSaved();
                }}
              />
            </SettingsRow>
            {(shortcutError || status.problem) && (
              <Notice tone="warning" title={shortcutError ? "The shortcut wasn't changed" : "The shortcut doesn't work now"}>
                {shortcutError || status.problem}
              </Notice>
            )}
            <SettingsRow
              label="Return key"
              desc="What it does with the selected login"
              icon={CornerDownLeft}
              htmlFor="quick-access-enter"
              saved={enterSaved.saved}
            >
              {canType ? (
                <Select value={status.enter} onValueChange={(value) => void changeEnter(value as EnterAction)}>
                  <SelectTrigger id="quick-access-enter" className="w-64">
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
          </>
        )}
      </SettingsSection>

      {status.enabled && status.typing === "permission" && (
        <SettingsSection
          title="Allow typing"
          icon={ShieldCheck}
          desc="macOS lets Badami type into other apps only after you allow it. Copying works without it."
        >
          <PermissionSteps
            lastStep="Come back here. Badami notices it by itself."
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
          ? { tone: "success", text: "Typing works." }
          : { tone: "danger", text: "The text didn't arrive as it was sent. Use copy instead, and check the permission." },
      );
    } catch (err) {
      setOutcome({ tone: "danger", text: errorText(err) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <SettingsSection title="Try it" icon={FlaskConical} desc="Badami types a sample text into this field, not one of your passwords">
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
      {outcome && <Notice tone={outcome.tone}>{outcome.text}</Notice>}
    </SettingsSection>
  );
}
