import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { motion } from "framer-motion";
import {
  ALargeSmall,
  AppWindow,
  Bot,
  Coffee,
  Download,
  Eye,
  FolderOpen,
  HeartPulse,
  Keyboard,
  KeyRound,
  Lock,
  Monitor,
  Palette,
  PanelBottom,
  PanelTop,
  Pin,
  Puzzle,
  RefreshCw,
  Repeat,
  Rocket,
  SquarePlus,
  Terminal,
  Timer,
  Type,
  type LucideIcon,
} from "lucide-react";
import { UpdateChecker } from "@/components/updater/UpdateChecker";
import { Collapse, GLIDE } from "@/components/ui/motion";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PageHeader } from "@/components/ui/page-header";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSettingsStore } from "@/stores/settingsStore";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import { PemKeyManager } from "@/components/server/PemKeyManager";
import { SyncSettingsPanel } from "@/components/sync/SyncSettingsPanel";
import { AiModels } from "@/components/ai/AiModels";
import { AiProviders } from "@/components/ai/AiProviders";
import { BrowserSettings } from "@/components/settings/BrowserSettings";
import { QuickAddSettings } from "@/components/settings/QuickAddSettings";
import { NumberSetting, SwitchSetting, TextSetting } from "@/components/settings/SettingFields";
import { type SettingsSectionId, useSettingsSection } from "@/components/settings/openSettings";
import { SettingsRow as Row, SettingsSection as Section } from "@/components/settings/SettingsSection";
import { ThemePicker } from "@/components/settings/ThemePicker";
import { useSettingAction } from "@/components/settings/useSettingAction";
import { VaultSettings } from "@/components/credentials/VaultSettings";
import { QuickAccessSettings } from "@/components/quick-access/QuickAccessSettings";
import { useTabActive } from "@/components/layout/TabActive";
import { useShowing } from "@/lib/currentView";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/settings/")({
  component: () => null,
});

const SECTIONS: { id: SettingsSectionId; label: string; icon: LucideIcon }[] = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "pomodoro", label: "Pomodoro", icon: Timer },
  { id: "today", label: "Today window", icon: AppWindow },
  { id: "system", label: "System", icon: Monitor },
  { id: "updates", label: "Updates", icon: Download },
  { id: "terminal", label: "SSH terminal", icon: Terminal },
  { id: "filemanager", label: "File manager", icon: FolderOpen },
  { id: "ai", label: "AI assistant", icon: Bot },
  { id: "sync", label: "Cloud sync", icon: RefreshCw },
  { id: "vault", label: "Credential vault", icon: Lock },
  { id: "quickaccess", label: "Quick Access", icon: Keyboard },
  { id: "quickadd", label: "Quick add", icon: SquarePlus },
  { id: "browser", label: "Browser extension", icon: Puzzle },
  { id: "pem", label: "Keys", icon: KeyRound },
];

export function SettingsPage() {
  const activeSection = useSettingsSection((s) => s.section);
  useShowing({
    kind: "settings_section",
    title: SECTIONS.find((s) => s.id === activeSection)?.label ?? activeSection,
  });

  return (
    <div className="@container flex h-full flex-col">
      <PageHeader title="Settings" subtitle="Changes save by themselves" />
      <div className="flex min-h-0 flex-1 pl-4">
        <div className="shrink-0 overflow-y-auto px-2 pt-1 pb-6">
          {/* Icons only when the window is narrow */}
          <nav aria-label="Settings sections" className="surface-card space-y-0.5 p-2 @2xl:w-52">
            {SECTIONS.map((s) => {
              const Icon = s.icon;
              const selected = activeSection === s.id;
              return (
                <SectionTip key={s.id} label={s.label}>
                <button
                  type="button"
                  onClick={() => useSettingsSection.setState({ section: s.id })}
                  aria-current={selected ? "page" : undefined}
                  aria-label={s.label}
                  className={cn(
                    "relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "font-semibold text-blue-ink"
                      : "text-ink-2 hover:bg-well hover:text-foreground",
                  )}
                >
                  {selected && (
                    <motion.span
                      layoutId="settings-section"
                      className="absolute inset-0 rounded-lg bg-blue-soft"
                      transition={GLIDE}
                    />
                  )}
                  <Icon className="relative size-4 shrink-0" />
                  <span className="relative hidden truncate @2xl:inline">{s.label}</span>
                </button>
                </SectionTip>
              );
            })}
          </nav>
        </div>

        {/* A new key per section starts it at the top */}
        <div key={activeSection} className="relative min-w-0 flex-1 overflow-y-auto pt-1 pr-6 pb-24 pl-2">
          <div className="motion-page max-w-[720px] space-y-4">
            <SectionContent section={activeSection} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The name beside an icon, but only while the names are hidden */
function SectionTip({ label, children }: { label: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && trigger.current!.offsetWidth < 80)}>
      <TooltipTrigger ref={trigger} asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function SectionContent({ section }: { section: SettingsSectionId }) {
  switch (section) {
    case "appearance":
      return <ThemePicker />;
    case "pomodoro":
      return (
        <Section title="Pomodoro timer">
          <NumberSetting settingKey="pomodoro_work_min" label="Work" icon={Timer} unit="min" units="minutes" min={1} max={120} defaultValue={25} />
          <NumberSetting settingKey="pomodoro_break_min" label="Break" icon={Coffee} unit="min" units="minutes" min={1} max={60} defaultValue={5} />
        </Section>
      );
    case "today":
      return (
        <Section title="Today window">
          <SwitchSetting settingKey="today_window_always_on_top" label="Always on top by default" desc="Applies the next time you open the Today window" icon={Pin} defaultValue />
        </Section>
      );
    case "system":
      return <SystemSection />;
    case "updates":
      return (
        <Section
          title="Updates"
          desc={
            <>
              Badami checks{" "}
              <a
                href="https://github.com/khalidinsan/badami/releases"
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-blue-ink hover:underline"
              >
                GitHub Releases
              </a>{" "}
              for new versions when it starts. An update is used after you restart.
            </>
          }
        >
          <UpdateChecker />
        </Section>
      );
    case "terminal":
      return <TerminalSection />;
    case "filemanager":
      return (
        <Section title="File manager">
          <SwitchSetting settingKey="file_manager_show_hidden" label="Show hidden files" desc="Show files that start with a dot by default" icon={Eye} defaultValue={false} />
        </Section>
      );
    case "ai":
      return (
        <>
          <AiProviders />
          <AiModels />
        </>
      );
    case "sync":
      return <SyncSettingsPanel />;
    case "vault":
      return <VaultSettings />;
    case "browser":
      return <BrowserSettings />;
    case "quickaccess":
      return <QuickAccessSettings />;
    case "quickadd":
      return <QuickAddSettings />;
    case "pem":
      return (
        <Section title="Keys">
          <PemKeyManager />
        </Section>
      );
  }
}

function SystemSection() {
  return (
    <Section title="System">
      <LaunchAtLogin />
      <SwitchSetting settingKey="close_to_tray" label="Close to system tray" desc="Closing the window keeps Badami running. When off, it quits." icon={PanelTop} defaultValue />
      {isMacOS() && (
        <SwitchSetting settingKey="show_dock_icon" label="Show app in Dock" desc="When off, open Badami from the menu bar icon" icon={PanelBottom} defaultValue />
      )}
    </Section>
  );
}

function LaunchAtLogin() {
  const { isActive } = useTabActive();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  /** Why the switch can't be used now */
  const [note, setNote] = useState("Checking your login items");
  const { row, run } = useSettingAction();

  // Again on every visit: it can be changed outside this page.
  useEffect(() => {
    if (!isActive) return;
    isEnabled().then(setEnabled, (err) => {
      console.error("Couldn't read the login item", err);
      setNote("Badami can't read your login items. Open this page again to try again.");
    });
  }, [isActive]);

  const change = async (on: boolean) => {
    setNote(on ? "Turning on" : "Turning off");
    setEnabled(null);
    await run(on ? "Couldn't turn it on" : "Couldn't turn it off", async () => {
      try {
        if (on) await enable();
        else await disable();
        setEnabled(on);
      } catch (err) {
        setEnabled(!on);
        throw err;
      }
    });
  };

  return (
    <Row
      label="Launch at login"
      desc={enabled === null ? note : "Start Badami when you log in"}
      icon={Rocket}
      htmlFor="launch-at-login"
      {...row}
    >
      <Switch id="launch-at-login" checked={enabled ?? false} disabled={enabled === null} onCheckedChange={(on) => void change(on)} />
    </Row>
  );
}

function TerminalSection() {
  const { getSetting, setSetting } = useSettingsStore();
  const { row, run } = useSettingAction();
  return (
    <>
      <Section title="Look of the terminal">
        <NumberSetting settingKey="ssh_terminal_font_size" label="Font size" icon={ALargeSmall} unit="px" min={8} max={32} defaultValue={13} />
        <TextSetting settingKey="ssh_terminal_font_family" label="Font family" desc="A font on this computer" icon={Type} defaultValue="JetBrains Mono" />
        <Row label="Terminal theme" desc="Colours of the terminal only" icon={Palette} htmlFor="ssh_terminal_theme" {...row}>
          <Select value={getSetting("ssh_terminal_theme", "dark")} onValueChange={(v) => void run("Couldn't save it", () => setSetting("ssh_terminal_theme", v))}>
            <SelectTrigger id="ssh_terminal_theme" className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="dark">Dark</SelectItem>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="monokai">Monokai</SelectItem>
              <SelectItem value="nord">Nord</SelectItem>
            </SelectContent>
          </Select>
        </Row>
      </Section>
      <Section title="Connection">
        <NumberSetting settingKey="ssh_keepalive_interval" label="Keepalive interval" desc="Keeps a quiet connection open" icon={HeartPulse} unit="s" units="seconds" min={5} max={300} defaultValue={30} />
        <SwitchSetting settingKey="ssh_auto_reconnect" label="Auto reconnect" desc="Connect again when the connection drops" icon={RefreshCw} defaultValue />
        <Collapse open={getSetting("ssh_auto_reconnect", "true") === "true"} className="-mt-4">
          <div className="pt-4">
            <NumberSetting settingKey="ssh_auto_reconnect_max_attempts" label="Attempts" icon={Repeat} indent min={1} max={20} defaultValue={5} />
          </div>
        </Collapse>
      </Section>
    </>
  );
}
