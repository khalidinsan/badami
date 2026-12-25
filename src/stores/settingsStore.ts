import { create } from "zustand";
import { db } from "@/db/client";
import { toastError } from "@/lib/errors";

/** Holds API keys, so it is stored in `device_settings`, which never syncs. */
const DEVICE_ONLY = new Set(["ai_providers"]);

interface SettingsState {
  settings: Record<string, string>;
  loaded: boolean;
  loadSettings: () => Promise<void>;
  getSetting: (key: string, defaultValue?: string) => string;
  /** Applies at once, and goes back to the old value and rejects when it can't be saved. */
  setSetting: (key: string, value: string) => Promise<void>;
  /** Like `setSetting`, but tells the user about a failure instead of rejecting. */
  saveSetting: (key: string, value: string) => Promise<boolean>;
}

// Writes run in order, so quick changes to one setting can't land out of order.
let lastWrite: Promise<unknown> = Promise.resolve();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: {},
  loaded: false,

  loadSettings: async () => {
    const rows = await db.selectFrom("settings").selectAll().execute();
    // Without them the other settings still work, and saving them fails too
    const deviceRows = await db
      .selectFrom("device_settings")
      .selectAll()
      .execute()
      .catch((err) => {
        console.error("Couldn't load the settings of this device:", err);
        return Object.entries(get().settings)
          .filter(([key]) => DEVICE_ONLY.has(key))
          .map(([key, value]) => ({ key, value }));
      });
    const settings: Record<string, string> = {};
    for (const row of [...rows, ...deviceRows]) {
      settings[row.key] = row.value;
    }
    set({ settings, loaded: true });
  },

  getSetting: (key: string, defaultValue = "") => {
    return get().settings[key] ?? defaultValue;
  },

  setSetting: async (key: string, value: string) => {
    const previous = get().settings[key];
    set((state) => ({ settings: { ...state.settings, [key]: value } }));
    const write = lastWrite.then(() =>
      db
        .insertInto(DEVICE_ONLY.has(key) ? "device_settings" : "settings")
        .values({ key, value })
        .onConflict((oc) => oc.column("key").doUpdateSet({ value }))
        .execute(),
    );
    lastWrite = write.catch(() => {});
    try {
      await write;
    } catch (err) {
      set((state) => {
        if (state.settings[key] !== value) return state;
        const settings = { ...state.settings };
        if (previous === undefined) delete settings[key];
        else settings[key] = previous;
        return { settings };
      });
      throw err;
    }
  },

  saveSetting: async (key, value) => {
    try {
      await get().setSetting(key, value);
      return true;
    } catch (err) {
      toastError("Couldn't save the setting", err, () => void get().saveSetting(key, value));
      return false;
    }
  },
}));
