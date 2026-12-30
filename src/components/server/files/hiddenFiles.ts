import { useSettingsStore } from "@/stores/settingsStore";

/** Setting: files that start with a dot are listed */
export const SHOW_HIDDEN = "file_manager_show_hidden";
/** Setting: the user has turned that switch in Files at least once */
export const HIDDEN_CHOSEN = "file_manager_hidden_chosen";

/** The tree in Code shows them until the user has chosen. From then on it does as Files does. */
export const useTreeShowsHidden = () =>
  useSettingsStore(
    (s) => s.getSetting(HIDDEN_CHOSEN, "false") !== "true" || s.getSetting(SHOW_HIDDEN, "false") === "true",
  );
