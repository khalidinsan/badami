import { create } from "zustand";
import { useAppTabStore } from "@/stores/appTabStore";

export type SettingsSectionId =
  | "appearance"
  | "pomodoro"
  | "today"
  | "system"
  | "updates"
  | "terminal"
  | "filemanager"
  | "ai"
  | "sync"
  | "vault"
  | "browser"
  | "quickaccess"
  | "quickadd"
  | "pem";

export const useSettingsSection = create<{ section: SettingsSectionId }>(() => ({
  section: "appearance",
}));

/** Show the Settings tab on a section. */
export function openSettings(section: SettingsSectionId) {
  useSettingsSection.setState({ section });
  useAppTabStore.getState().openPath("/settings");
}
