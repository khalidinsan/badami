import { useId, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import { ChevronDown, FolderOpen, Globe, Link2, Save } from "lucide-react";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { Collapse, ListRow } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { ErrorState } from "@/components/ui/view-state";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useBrowserStatus, type BrowserStatus, type KnownBrowser, type PairedBrowser } from "./browserLink";
import { Notice } from "./Notice";
import { IconPlate, SettingsRow, SettingsSection } from "./SettingsSection";
import { Steps } from "./Steps";
import { useSettingAction } from "./useSettingAction";

export function BrowserSettings() {
  const { status, error, reload } = useBrowserStatus();
  const [turning, setTurning] = useState<"on" | "off" | null>(null);
  const enabled = useSettingAction();
  const offer = useSettingAction();

  if (!status) {
    return (
      <SettingsSection title="Browser extension">
        {error ? (
          <ErrorState compact title="Couldn't load the browser settings" error={error} onRetry={reload} />
        ) : (
          <Skeleton className="h-9 rounded-xl" />
        )}
      </SettingsSection>
    );
  }

  const setEnabled = (on: boolean) => {
    setTurning(on ? "on" : "off");
    void enabled
      .run(on ? "Couldn't set up every browser" : "Couldn't turn it off", () =>
        invoke("browser_set_enabled", { on }).finally(reload),
      )
      .then(() => setTurning(null));
  };

  const installed = status.browsers.filter((browser) => browser.installed);
  const others = status.browsers.filter((browser) => !browser.installed);
  const rows = listBrowsers(status);

  return (
    <>
      <SettingsSection
        title="Browser extension"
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
          {...enabled.row}
        >
          <Switch
            id="browser-extension"
            checked={status.enabled}
            disabled={turning !== null}
            onCheckedChange={setEnabled}
          />
        </SettingsRow>
        <Collapse open={status.enabled} className="-mt-4">
          <div className="pt-4">
          <SettingsRow
            label="Offer to save logins"
            desc="The extension asks after you sign in with a new or changed password"
            icon={Save}
            htmlFor="browser-offer-to-save"
            {...offer.row}
          >
            <Switch
              id="browser-offer-to-save"
              checked={status.offerToSave}
              onCheckedChange={(on) =>
                void offer.run("Couldn't save it", () => invoke("browser_set_offer_to_save", { on }).finally(reload))
              }
            />
          </SettingsRow>
          </div>
        </Collapse>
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

      <Collapse open={status.enabled || status.paired.length > 0}>
        <SettingsSection
          title="Your browsers"
          desc={
            status.enabled
              ? "Set up the extension in each one. Each has its own key, and Remove stops it at once."
              : "They can't reach Badami while the extension is off"
          }
        >
          <AnimatePresence initial={false}>
            {rows.map(({ key, browser, paired }) => (
              <ListRow key={key}>
                <BrowserRow browser={browser} paired={paired} canSetUp={status.enabled} onRemoved={reload} />
              </ListRow>
            ))}
          </AnimatePresence>
          {status.enabled && installed.length === 0 && (
            <p className="text-[13px] text-ink-2">
              Badami found no browser that it can work with. Open your browser once, then come back.
            </p>
          )}
          {status.enabled && others.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Not installed: {others.map((browser) => browser.name).join(", ")}
            </p>
          )}
        </SettingsSection>
      </Collapse>
    </>
  );
}

interface Row {
  key: string;
  browser?: KnownBrowser;
  paired?: PairedBrowser;
}

/** Installed browsers with what is connected in them, then connected ones that Badami doesn't know. */
function listBrowsers({ enabled, browsers, paired }: BrowserStatus): Row[] {
  const installed = enabled ? browsers.filter((b) => b.installed) : [];
  const own = installed.flatMap((browser): Row[] => {
    const connected = paired.filter((p) => p.browser === browser.id);
    return connected.length > 0
      ? connected.map((p) => ({ key: p.id, browser, paired: p }))
      : [{ key: browser.id, browser }];
  });
  const rest = paired.filter((p) => !installed.some((b) => b.id === p.browser));
  return [...own, ...rest.map((p) => ({ key: p.id, browser: browsers.find((b) => b.id === p.browser), paired: p }))];
}

function BrowserRow({
  browser,
  paired,
  canSetUp,
  onRemoved,
}: Omit<Row, "key"> & { canSetUp: boolean; onRemoved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const stepsId = useId();
  const name = paired?.name ?? browser!.name;

  const remove = () =>
    void confirmAction({
      title: `Remove “${name}”?`,
      description: "It can't fill or save logins any more. Your logins stay, and you can connect it again.",
      icon: Globe,
      confirmLabel: "Remove browser",
      cancelLabel: "Keep it",
      destructive: true,
      run: async () => {
        await invoke("browser_forget", { id: paired!.id });
        await onRemoved();
      },
      runningLabel: "Removing",
      failedTitle: "Couldn't remove the browser",
    });

  return (
    <div>
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
        <IconPlate icon={Globe} />
        <div className="min-w-36 flex-1">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="text-xs text-muted-foreground">
            {paired
              ? `Connected on ${dayjs(paired.pairedAt).format("MMMM D, YYYY")}, last used ${dayjs(paired.lastUsedAt).fromNow()}`
              : browser!.connected
                ? "Open Badami in it, and choose Connect"
                : "Needs the extension"}
          </p>
        </div>
        {paired ? (
          <StatusPill tone={browser?.connected ? "ok" : "idle"}>{browser?.connected ? "Connected" : "Not open now"}</StatusPill>
        ) : (
          browser!.connected && <StatusPill tone="ok">Ready to connect</StatusPill>
        )}
        {paired && (
          <Button size="sm" variant="ghost" aria-label={`Remove ${name}`} onClick={remove}>
            Remove
          </Button>
        )}
        {canSetUp && browser && (
          <Button
            size="sm"
            variant={paired ? "ghost" : "secondary"}
            aria-expanded={open}
            aria-controls={stepsId}
            aria-label={`How to set up ${browser.name}`}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown className={cn("transition-transform duration-200 ease-out-quint", open && "rotate-180")} />
            Set up
          </Button>
        )}
      </div>
      {browser && (
        <div id={stepsId}>
          <Collapse open={open && canSetUp}>
            <div className="pt-3">
              <SetupSteps browser={browser} />
            </div>
          </Collapse>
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
      <Steps
        current={folder ? 1 : 0}
        steps={[
          {
            title: "Show the folder, and keep it. The browser loads the extension from there.",
            content: (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" loading={preparing} onClick={() => void showFolder()}>
                    <FolderOpen />
                    {preparing ? "Copying the extension" : "Show folder"}
                  </Button>
                  {folder && <Address text={folder} label="folder path" />}
                </div>
                {problem && (
                  <p role="alert" className="text-xs text-danger-ink">
                    {problem}
                  </p>
                )}
              </>
            ),
          },
          {
            title: `Open this page in ${browser.name}${isFirefox ? "" : ", and turn on Developer mode"}`,
            content: <Address text={page} label="page address" />,
          },
          {
            title: isFirefox ? (
              <>
                Choose <b>Load Temporary Add-on</b> and pick the file <b>manifest.json</b> in the folder <b>firefox</b>
              </>
            ) : (
              <>
                Choose <b>Load unpacked</b> and pick the folder <b>chromium</b>.
                {isMacOS() && " In the file window, press Cmd+Shift+G to paste the folder path."}
              </>
            ),
          },
          {
            title: (
              <>
                Open Badami from the extensions button in {browser.name} and choose <b>Connect</b>. Badami then asks you
                to confirm.
              </>
            ),
          },
        ]}
      />
      {isFirefox && (
        <p className="text-xs text-warning-ink">
          Firefox forgets the extension when it closes, because it isn't signed yet. Load it again after a restart.
        </p>
      )}
    </div>
  );
}

function Address({ text, label }: { text: string; label: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-xl bg-card py-0.5 pr-0.5 pl-2.5">
      <code className="min-w-0 truncate font-mono text-xs select-all" title={text}>
        {text}
      </code>
      <CopyButton text={text} label={`Copy ${label}`} />
    </span>
  );
}
