import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CommandPalette } from "@/components/search/CommandPalette";
import { Toaster } from "@/components/ui/sonner";
import { useUnlockStore } from "@/lib/vaultUnlock";
import { useSettingsStore } from "@/stores/settingsStore";

export const Route = createFileRoute("/search")({
  component: SearchPage,
});

const hide = () => void invoke("search_window_hide");

/** The page of the Quick Search window, which is hidden instead of closed. */
function SearchPage() {
  // A new search is ready before the window opens again, and then only looks for changes
  const [session, setSession] = useState(0);
  const [shown, setShown] = useState(0);
  const isAsking = useUnlockStore((s) => s.request !== null);

  useEffect(() => {
    const listeners = [
      listen("search-shown", () => {
        setShown((n) => n + 1);
        useSettingsStore.getState().loadSettings().catch((err) => console.error("Couldn't load the settings:", err));
      }),
      listen("search-hidden", () => {
        useUnlockStore.getState().request?.answer(false);
        setSession((n) => n + 1);
      }),
    ];
    return () => {
      for (const listener of listeners) listener.then((stop) => stop()).catch(() => {});
    };
  }, []);

  // Touch ID takes the keyboard, which would hide the window
  useEffect(() => {
    void invoke("search_window_hold", { on: isAsking });
  }, [isAsking]);

  return (
    <>
      <CommandPalette key={session} isWindow shown={shown} onClose={hide} />
      <Toaster position="center" />
    </>
  );
}
