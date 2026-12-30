import { useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { ChevronDown, FolderOpen, Globe, Link2, Puzzle, Save } from "lucide-react";
import { CopyButton } from "@/components/ai/CopyButton";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { ErrorState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useBrowserStatus, type KnownBrowser, type PairedBrowser } from "./browserLink";
import { Notice } from "./Notice";
import { IconPlate, SettingsRow, SettingsSection } from "./SettingsSection";
import { useSaved } from "./useSaved";

export function BrowserSettings() {
  const { status, error, reload } = useBrowserStatus();
  const [turning, setTurning] = useState<"on" | "off" | null>(null);
  const enabledSaved = useSaved();
  const offerSaved = useSaved();

  if (!status) {
    return (
      <SettingsSection title="Browser extension" icon={Puzzle}>
        {error ? (
          <ErrorState compact title="Couldn't load the browser settings" error={error} onRetry={reload} />
        ) : (
          <Skeleton className="h-9 rounded-xl" />
        )}
      </SettingsSection>
    );
  }

  const setEnabled = async (on: boolean) => {
    setTurning(on ? "on" : "off");
    try {
      await invoke("browser_set_enabled", { on });
      enabledSaved.markSaved();
    } catch (err) {
      toastError(on ? "Couldn't set up every browser" : "Couldn't turn off the browser extension", err);
    } finally {
      await reload();
      setTurning(null);
    }
  };

  const setOffer = async (on: boolean) => {
    try {
      await invoke("browser_set_offer_to_save", { on });
      offerSaved.markSaved();
    } catch (err) {
      toastError("Couldn't save the setting", err);
    }
    await reload();
  };

  const installed = status.browsers.filter((browser) => browser.installed);
  const others = status.browsers.filter((browser) => !browser.installed);

  return (
    <>
      <SettingsSection
        title="Browser extension"
        icon={Puzzle}
        desc="Fills and saves logins on websites. The vault stays in Badami, so Badami has to be open."
      >
        <SettingsRow
          label="Browser extension"
          desc={
            turning
              ? `Turning ${turning}`
              : status.enabled
                ? "Browsers that you connect can ask Badami for logins"
                : "Off. No browser can reach Badami"
          }
          icon={Link2}
          htmlFor="browser-extension"
          saved={enabledSaved.saved}
        >
          <Switch
            id="browser-extension"
            checked={status.enabled}
            disabled={turning !== null}
            onCheckedChange={(on) => void setEnabled(on)}
          />
        </SettingsRow>
        {status.enabled && (
          <SettingsRow
            label="Offer to save logins"
            desc="The extension asks after you sign in with a new or changed password"
            icon={Save}
            htmlFor="browser-offer-to-save"
            saved={offerSaved.saved}
          >
            <Switch
              id="browser-offer-to-save"
              checked={status.offerToSave}
              onCheckedChange={(on) => void setOffer(on)}
            />
          </SettingsRow>
        )}
        {status.enabled && status.problem && (
          <Notice
            tone="warning"
            title="Not everything works"
            actions={
              <Button size="sm" variant="outline" onClick={() => void reload()}>
                Check again
              </Button>
            }
          >
            {status.problem}
          </Notice>
        )}
      </SettingsSection>

      {status.enabled && (
        <SettingsSection title="Your browsers" icon={Globe} desc="Set up the extension in each browser you use">
          {installed.map((browser) => (
            <BrowserRow
              key={browser.id}
              browser={browser}
              isPaired={status.paired.some((paired) => paired.browser === browser.id)}
            />
          ))}
          {installed.length === 0 && (
            <p className="text-[13px] text-ink-2">
              Badami found no browser that it can work with. Open your browser once, then come back.
            </p>
          )}
          {others.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Not installed: {others.map((browser) => browser.name).join(", ")}
            </p>
          )}
        </SettingsSection>
      )}

      {(status.enabled || status.paired.length > 0) && (
        <SettingsSection
          title="Connected browsers"
          icon={Link2}
          desc="Each one has its own key. Remove one to stop it at once."
        >
          {status.paired.length === 0 ? (
            <p className="text-[13px] text-ink-2">
              None yet. Open the extension in your browser and choose Connect.
            </p>
          ) : (
            <ul className="space-y-3">
              {status.paired.map((paired) => (
                <PairedRow key={paired.id} paired={paired} onRemoved={reload} />
              ))}
            </ul>
          )}
        </SettingsSection>
      )}
    </>
  );
}

function BrowserRow({ browser, isPaired }: { browser: KnownBrowser; isPaired: boolean }) {
  const [open, setOpen] = useState(false);
  const stepsId = `browser-steps-${browser.id}`;
  return (
    <div>
      <div className="flex min-h-9 flex-wrap items-center gap-3">
        <IconPlate icon={Globe} />
        <p className="min-w-0 flex-1 text-sm font-medium">{browser.name}</p>
        {browser.connected ? (
          <StatusPill tone="ok">{isPaired ? "Connected" : "Ready to connect"}</StatusPill>
        ) : isPaired ? (
          <StatusPill tone="idle">Not open now</StatusPill>
        ) : (
          <StatusPill tone="new">Needs the extension</StatusPill>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          aria-controls={stepsId}
          aria-label={`How to set up ${browser.name}`}
          onClick={() => setOpen(!open)}
        >
          Set up
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      {open && (
        <div id={stepsId} className="mt-3 sm:ml-12">
          <SetupSteps browser={browser} />
        </div>
      )}
    </div>
  );
}

const EXTENSION_PAGES: Record<string, string> = {
  edge: "edge://extensions",
  brave: "brave://extensions",
  arc: "arc://extensions",
  vivaldi: "vivaldi://extensions",
  opera: "opera://extensions",
  firefox: "about:debugging#/runtime/this-firefox",
};

/** The extension isn't in a store yet, so the browser loads it from a folder. */
function SetupSteps({ browser }: { browser: KnownBrowser }) {
  const isFirefox = browser.id === "firefox";
  const page = EXTENSION_PAGES[browser.id] ?? "chrome://extensions";
  const [folder, setFolder] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  const showFolder = async () => {
    setPreparing(true);
    setProblem(null);
    try {
      setFolder(await invoke<string>("browser_extension_folder"));
      await invoke("browser_show_extension_folder");
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setPreparing(false);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl bg-well p-4">
      <ol className="space-y-3">
        <Step number={1}>
          <p>Show the folder with the extension. Keep it, because the browser loads the extension from there.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" loading={preparing} onClick={() => void showFolder()}>
              {!preparing && <FolderOpen />}
              {preparing ? "Copying the extension" : "Show the folder"}
            </Button>
            {folder && <Address text={folder} label="folder path" />}
          </div>
          {problem && (
            <p role="alert" className="text-xs text-danger-ink">
              {problem}
            </p>
          )}
        </Step>
        <Step number={2}>
          <p>
            Open this page in {browser.name}
            {isFirefox ? "." : ", and turn on Developer mode."}
          </p>
          <Address text={page} label="page address" />
        </Step>
        <Step number={3}>
          {isFirefox ? (
            <p>
              Choose <b>Load Temporary Add-on</b> and pick the file <b>manifest.json</b> in the folder <b>firefox</b>.
            </p>
          ) : (
            <p>
              Choose <b>Load unpacked</b> and pick the folder <b>chromium</b>.
              {isMacOS() && " In the file window, press Cmd+Shift+G to paste the folder path."}
            </p>
          )}
        </Step>
        <Step number={4}>
          <p>
            Open Badami from the extensions button in {browser.name} and choose <b>Connect</b>. Badami then asks you to
            confirm.
          </p>
        </Step>
      </ol>
      {isFirefox && (
        <p className="text-xs text-warning-ink">
          Firefox removes the extension when it closes, because it isn't signed yet. Load it again after a restart.
        </p>
      )}
    </div>
  );
}

function Step({ number, children }: { number: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-[13px] text-ink-2">
      <span
        aria-hidden
        className="grid size-5 shrink-0 place-items-center rounded-full bg-blue-soft text-[11px] font-semibold text-blue-ink"
      >
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">{children}</div>
    </li>
  );
}

function Address({ text, label }: { text: string; label: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-lg bg-card py-0.5 pr-0.5 pl-2.5">
      <code className="min-w-0 truncate font-mono text-xs select-all" title={text}>
        {text}
      </code>
      <CopyButton text={text} label={`Copy ${label}`} />
    </span>
  );
}

function PairedRow({ paired, onRemoved }: { paired: PairedBrowser; onRemoved: () => Promise<void> }) {
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    const confirmed = await confirmAction({
      title: `Remove ${paired.name}?`,
      description: "It can't fill or save logins any more. Your logins stay in Badami, and you can connect it again.",
      confirmLabel: "Remove browser",
      destructive: true,
    });
    if (!confirmed) return;
    setRemoving(true);
    try {
      await invoke("browser_forget", { id: paired.id });
    } catch (err) {
      toastError("Couldn't remove the browser", err);
    }
    await onRemoved();
    setRemoving(false);
  };
  return (
    <li className="flex min-h-9 items-center gap-3">
      <IconPlate icon={Globe} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{paired.name}</p>
        <p className="text-xs text-muted-foreground">
          Connected on {dayjs(paired.pairedAt).format("D MMM YYYY")}, last used {dayjs(paired.lastUsedAt).fromNow()}
        </p>
      </div>
      <Button size="sm" variant="ghost" loading={removing} aria-label={`Remove ${paired.name}`} onClick={() => void remove()}>
        {removing ? "Removing" : "Remove"}
      </Button>
    </li>
  );
}
