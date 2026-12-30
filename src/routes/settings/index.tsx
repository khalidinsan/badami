import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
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
  Settings2,
  Terminal,
  Timer,
  Type,
  type LucideIcon,
} from "lucide-react";
import { UpdateChecker } from "@/components/updater/UpdateChecker";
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
import { NumberSetting, SwitchSetting, TextSetting } from "@/components/settings/SettingFields";
import { type SettingsSectionId, useSettingsSection } from "@/components/settings/openSettings";
import { SettingsRow as Row, SettingsSection as Section } from "@/components/settings/SettingsSection";
import { ThemePicker } from "@/components/settings/ThemePicker";
import { useSaved } from "@/components/settings/useSaved";
import { VaultSettings } from "@/components/credentials/VaultSettings";
import { QuickAccessSettings } from "@/components/quick-access/QuickAccessSettings";
import { useTabActive } from "@/components/layout/TabActive";
import { useShowing } from "@/lib/currentView";
import { toastError } from "@/lib/errors";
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
  { id: "browser", label: "Browser extension", icon: Puzzle },
  { id: "pem", label: "PEM keys", icon: KeyRound },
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
                <button
                  key={s.id}
                  type="button"
                  onClick={() => useSettingsSection.setState({ section: s.id })}
                  aria-current={selected ? "page" : undefined}
                  aria-label={s.label}
                  title={s.label}
                  className={cn(
                    "relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] outline-none transition-[color,background-color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]",
                    selected
                      ? "font-semibold text-blue-ink"
                      : "text-ink-2 hover:bg-well hover:text-foreground",
                  )}
                >
                  {selected && (
                    <motion.span
                      layoutId="settings-section"
                      className="absolute inset-0 rounded-lg bg-blue-soft"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                    />
                  )}
                  <Icon className="relative size-4 shrink-0" />
                  <span className="relative hidden truncate @2xl:inline">{s.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* A new key per section starts it at the top */}
        <div key={activeSection} className="relative min-w-0 flex-1 overflow-y-auto pt-1 pr-6 pb-24 pl-2">
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="max-w-[720px] space-y-4"
          >
            <SectionContent section={activeSection} />
          </motion.div>
        </div>
      </div>
    </div>
  );
}

function SectionContent({ section }: { section: SettingsSectionId }) {
  switch (section) {
    case "appearance":
      return <ThemePicker />;
    case "pomodoro":
      return (
        <Section title="Pomodoro timer" icon={Timer}>
          <NumberSetting settingKey="pomodoro_work_min" label="Work duration" icon={Timer} unit="minutes" min={1} max={120} defaultValue={25} />
          <NumberSetting settingKey="pomodoro_break_min" label="Break duration" icon={Coffee} unit="minutes" min={1} max={60} defaultValue={5} />
        </Section>
      );
    case "today":
      return (
        <Section title="Today window" icon={AppWindow}>
          <SwitchSetting settingKey="today_window_always_on_top" label="Always on top by default" desc="Applies the next time you open the Today window" icon={Pin} defaultValue />
        </Section>
      );
    case "system":
      return <SystemSection />;
    case "updates":
      return (
        <Section
          title="Updates"
          icon={Download}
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
        <Section title="File manager" icon={FolderOpen}>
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
    case "pem":
      return (
        <Section title="PEM keys" icon={KeyRound}>
          <PemKeyManager />
        </Section>
      );
  }
}

function SystemSection() {
  return (
    <Section title="System" icon={Monitor}>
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
  const { saved, markSaved } = useSaved();

  // Again on every visit: it can be changed outside this page.
  useEffect(() => {
    if (!isActive) return;
    isEnabled().then(setEnabled, (err) => {
      console.error("Couldn't read the login item", err);
      setNote("Badami can't read your login items. Open this page again to retry.");
    });
  }, [isActive]);

  const change = async (on: boolean) => {
    setNote(on ? "Turning on" : "Turning off");
    setEnabled(null);
    try {
      if (on) await enable();
      else await disable();
      setEnabled(on);
      markSaved();
    } catch (err) {
      setEnabled(!on);
      toastError(on ? "Couldn't turn on launch at login" : "Couldn't turn off launch at login", err);
    }
  };

  return (
    <Row
      label="Launch at login"
      desc={enabled === null ? note : "Start Badami when you log in"}
      icon={Rocket}
      htmlFor="launch-at-login"
      saved={saved}
    >
      <Switch id="launch-at-login" checked={enabled ?? false} disabled={enabled === null} onCheckedChange={(on) => void change(on)} />
    </Row>
  );
}

function TerminalSection() {
  const { getSetting, saveSetting } = useSettingsStore();
  const { saved, markSaved } = useSaved();
  const changeTheme = async (theme: string) => {
    if (await saveSetting("ssh_terminal_theme", theme)) markSaved();
  };
  return (
    <>
      <Section title="Look" icon={Palette}>
        <NumberSetting settingKey="ssh_terminal_font_size" label="Font size" icon={Type} min={8} max={32} defaultValue={13} />
        <TextSetting settingKey="ssh_terminal_font_family" label="Font family" desc="A font on this computer" icon={Settings2} defaultValue="JetBrains Mono" />
        <Row label="Terminal theme" desc="Colours of the terminal only" icon={Palette} htmlFor="ssh_terminal_theme" saved={saved}>
          <Select value={getSetting("ssh_terminal_theme", "dark")} onValueChange={(v) => void changeTheme(v)}>
            <SelectTrigger id="ssh_terminal_theme" className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="dark">Dark</SelectItem>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="monokai">Monokai</SelectItem>
              <SelectItem value="nord">Nord</SelectItem>
            </SelectContent>
          </Select>
        </Row>
      </Section>
      <Section title="Connection" icon={Terminal}>
        <NumberSetting settingKey="ssh_keepalive_interval" label="Keepalive interval" desc="Keeps a quiet connection open" icon={HeartPulse} unit="seconds" min={5} max={300} defaultValue={30} />
        <SwitchSetting settingKey="ssh_auto_reconnect" label="Auto reconnect" desc="Connect again when the connection drops" icon={RefreshCw} defaultValue />
        {getSetting("ssh_auto_reconnect", "true") === "true" && (
          <NumberSetting settingKey="ssh_auto_reconnect_max_attempts" label="Max reconnect attempts" icon={Repeat} min={1} max={20} defaultValue={5} />
        )}
      </Section>
    </>
  );
}
