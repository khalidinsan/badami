import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Settings, Timer, Monitor, Rocket, Moon, Sun, KeyRound, Terminal, FolderOpen, Lock, RefreshCw, Bot, Boxes, Download, type LucideIcon } from "lucide-react";
import { UpdateChecker } from "@/components/updater/UpdateChecker";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSettingsStore } from "@/stores/settingsStore";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import { PemKeyManager } from "@/components/server/PemKeyManager";
import { SyncSettingsPanel } from "@/components/sync/SyncSettingsPanel";
import { AiModels } from "@/components/ai/AiModels";
import { AiProviders } from "@/components/ai/AiProviders";
import { NumberSetting, SwitchSetting, TextSetting } from "@/components/settings/SettingFields";
import { type SettingsSectionId, useSettingsSection } from "@/components/settings/openSettings";
import { SettingsRow as Row, SettingsSection as Section } from "@/components/settings/SettingsSection";
import { VaultSettings } from "@/components/credentials/VaultSettings";
import { useTabActive } from "@/components/layout/TabActive";
import { saveTheme } from "@/lib/appSettings";
import { useShowing } from "@/lib/currentView";
import { toastError } from "@/lib/errors";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/settings/")({
  component: () => null,
});

const SECTIONS: { id: SettingsSectionId; label: string; icon: LucideIcon }[] = [
  { id: "appearance", label: "Appearance", icon: Monitor },
  { id: "pomodoro", label: "Pomodoro", icon: Timer },
  { id: "today", label: "Today Window", icon: Monitor },
  { id: "system", label: "System", icon: Rocket },
  { id: "updates", label: "Updates", icon: Download },
  { id: "terminal", label: "SSH Terminal", icon: Terminal },
  { id: "filemanager", label: "File Manager", icon: FolderOpen },
  { id: "ai", label: "AI Assistant", icon: Bot },
  { id: "sync", label: "Cloud Sync", icon: RefreshCw },
  { id: "vault", label: "Credential Vault", icon: Lock },
  { id: "pem", label: "PEM Keys", icon: KeyRound },
];

export function SettingsPage() {
  const activeSection = useSettingsSection((s) => s.section);
  const { isActive } = useTabActive();
  useShowing({
    kind: "settings_section",
    title: SECTIONS.find((s) => s.id === activeSection)?.label ?? activeSection,
  });
  const [autostart, setAutostart] = useState<boolean | null>(null);

  // Again on every visit: it can be changed outside this page.
  useEffect(() => {
    if (!isActive) return;
    isEnabled()
      .then(setAutostart)
      .catch((err) => console.error("Couldn't read the login item", err));
  }, [isActive]);

  const theme = useSettingsStore((s) => s.settings.app_theme ?? "dark");

  const handleThemeChange = (newTheme: string) => {
    saveTheme(newTheme).catch((err) =>
      toastError("Couldn't save the setting", err, () => handleThemeChange(newTheme)),
    );
  };

  const handleAutostartToggle = async (enabled: boolean) => {
    setAutostart(null);
    try {
      if (enabled) await enable();
      else await disable();
      setAutostart(enabled);
    } catch (err) {
      setAutostart(!enabled);
      toastError(
        enabled ? "Couldn't turn on launch at login" : "Couldn't turn off launch at login",
        err,
      );
    }
  };

  return (
    <div className="flex h-full">
      {/* Sidebar nav */}
      <div className="w-[180px] shrink-0 overflow-y-auto border-r border-border/40 py-4 px-2">
        <div className="mb-4 px-2 flex items-center gap-2">
          <Settings className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">Settings</span>
        </div>
        <nav className="space-y-0.5">
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            return (
              <button
                key={s.id}
                onClick={() => useSettingsSection.setState({ section: s.id })}
                aria-current={activeSection === s.id ? "page" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                  activeSection === s.id
                    ? "bg-primary/10 text-primary font-medium"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {s.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Content area */}
      <ScrollArea className="flex-1">
        <div className="max-w-xl px-6 py-6">
          {activeSection === "appearance" && (
            <Section title="Appearance" icon={Monitor}>
              <div className="flex items-center gap-3">
                {(["light", "dark", "system"] as const).map((t) => (
                  <Button key={t} variant={theme === t ? "default" : "outline"} aria-pressed={theme === t} size="sm" className="gap-2" onClick={() => handleThemeChange(t)}>
                    {t === "light" && <Sun className="h-3.5 w-3.5" />}
                    {t === "dark" && <Moon className="h-3.5 w-3.5" />}
                    {t === "system" && <Monitor className="h-3.5 w-3.5" />}
                    <span className="capitalize">{t}</span>
                  </Button>
                ))}
              </div>
            </Section>
          )}

          {activeSection === "pomodoro" && (
            <Section title="Pomodoro Timer" icon={Timer}>
              <NumberSetting settingKey="pomodoro_work_min" label="Work duration (min)" min={1} max={120} defaultValue={25} />
              <Separator />
              <NumberSetting settingKey="pomodoro_break_min" label="Break duration (min)" min={1} max={60} defaultValue={5} />
            </Section>
          )}

          {activeSection === "today" && (
            <Section title="Today Window" icon={Monitor}>
              <SwitchSetting settingKey="today_window_always_on_top" label="Always on top by default" desc="Applies the next time you open the Today window" defaultValue />
            </Section>
          )}

          {activeSection === "system" && (
            <Section title="System" icon={Rocket}>
              <Row label="Launch at login" desc="Automatically start Badami when you log in" htmlFor="launch-at-login">
                <Switch id="launch-at-login" checked={autostart ?? false} disabled={autostart === null} onCheckedChange={handleAutostartToggle} />
              </Row>
              <Separator />
              <SwitchSetting settingKey="close_to_tray" label="Close to system tray" desc="Closing the window keeps Badami running. When off, it quits." defaultValue />
              {isMacOS() && (
                <>
                  <Separator />
                  <SwitchSetting settingKey="show_dock_icon" label="Show app in Dock" desc="When off, open Badami from the menu bar icon" defaultValue />
                </>
              )}
            </Section>
          )}

          {activeSection === "updates" && (
            <Section title="Updates" icon={Download}>
              <p className="text-xs text-muted-foreground">
                Badami checks{" "}
                <a
                  href="https://github.com/khalidinsan/badami/releases"
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary underline"
                >
                  GitHub Releases
                </a>{" "}
                for new versions when it starts. An update is used after you restart.
              </p>
              <Separator />
              <UpdateChecker compact />
            </Section>
          )}

          {activeSection === "terminal" && <TerminalSection />}
          {activeSection === "filemanager" && <FileManagerSection />}
          {activeSection === "ai" && (
            <div className="space-y-8">
              <Section title="AI Providers" icon={Bot}>
                <AiProviders />
              </Section>
              <Section title="Models" icon={Boxes}>
                <AiModels />
              </Section>
            </div>
          )}
          {activeSection === "sync" && (
            <Section title="Cross-Device Sync" icon={RefreshCw}>
              <SyncSettingsPanel />
            </Section>
          )}
          {activeSection === "vault" && <VaultSettings />}
          {activeSection === "pem" && (
            <Section title="PEM Keys" icon={KeyRound}>
              <PemKeyManager />
            </Section>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function TerminalSection() {
  const { getSetting, saveSetting } = useSettingsStore();
  return (
    <Section title="SSH Terminal" icon={Terminal}>
      <NumberSetting settingKey="ssh_terminal_font_size" label="Font size" min={8} max={32} defaultValue={13} />
      <Separator />
      <TextSetting settingKey="ssh_terminal_font_family" label="Font family" defaultValue="JetBrains Mono" />
      <Separator />
      <Row label="Terminal theme" htmlFor="ssh_terminal_theme">
        <Select value={getSetting("ssh_terminal_theme", "dark")} onValueChange={(v) => void saveSetting("ssh_terminal_theme", v)}>
          <SelectTrigger id="ssh_terminal_theme" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="dark">Dark</SelectItem>
            <SelectItem value="light">Light</SelectItem>
            <SelectItem value="monokai">Monokai</SelectItem>
            <SelectItem value="nord">Nord</SelectItem>
          </SelectContent>
        </Select>
      </Row>
      <Separator />
      <NumberSetting settingKey="ssh_keepalive_interval" label="Keepalive interval (sec)" min={5} max={300} defaultValue={30} />
      <Separator />
      <SwitchSetting settingKey="ssh_auto_reconnect" label="Auto reconnect" desc="Automatically reconnect on connection drop" defaultValue />
      {getSetting("ssh_auto_reconnect", "true") === "true" && (
        <>
          <Separator />
          <NumberSetting settingKey="ssh_auto_reconnect_max_attempts" label="Max reconnect attempts" min={1} max={20} defaultValue={5} />
        </>
      )}
    </Section>
  );
}

function FileManagerSection() {
  return (
    <Section title="File Manager" icon={FolderOpen}>
      <SwitchSetting settingKey="file_manager_show_hidden" label="Show hidden files" desc="Display dotfiles by default" defaultValue={false} />
    </Section>
  );
}
