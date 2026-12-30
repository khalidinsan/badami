import React, { useState, useEffect, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { MotionConfig } from "framer-motion";
import { TooltipProvider } from "@/components/ui/tooltip";
import { routeTree } from "./routeTree.gen";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AppLogo } from "@/components/ui/app-logo";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { initDatabase } from "@/db/client";
import { createNotification } from "@/db/queries/notifications";
import { moveKeysToDevice } from "@/lib/aiProviders";
import { errorText } from "@/lib/errors";
import { installInAppDrag } from "@/lib/inAppDrag";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { syncNow, useSyncStore, watchSync } from "@/stores/syncStore";
import { applyTheme, initTheme } from "@/lib/theme";
import { CrashScreen, ErrorBoundary } from "@/components/ErrorBoundary";
import "./index.css";

// Disable native browser right-click context menu globally.
// App UI provides its own context menus + ErrorBoundary "Reload" when needed.
document.addEventListener("contextmenu", (e) => e.preventDefault());

// Apply theme immediately from localStorage (no db wait needed)
initTheme();
installInAppDrag();

const router = createRouter({
  routeTree,
  defaultErrorComponent: ({ error, reset }) => <CrashScreen error={error} onRetry={reset} />,
  defaultNotFoundComponent: () => (
    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
      Page not found
    </div>
  ),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const isMainWindow = getCurrentWindow().label === "main";

/**
 * Open the database and load what every screen needs. Rejects only when the
 * database can't be opened, and can be called again then. Resolves to text for
 * the user when the app opened but something needs attention.
 */
async function boot(): Promise<string[]> {
  await watchSync();
  const { sync, warning } = await initDatabase();
  useSyncStore.setState(sync);
  // Not awaited: the keychain may ask the user for permission first
  void useCredentialStore.getState().initVault();

  const problems = warning ? [warning] : [];
  const settings = useSettingsStore.getState();
  try {
    await settings.loadSettings();
    applyTheme(settings.getSetting("app_theme", "dark"));
  } catch (err) {
    console.error("Couldn't load the settings:", err);
    problems.push(`Your settings could not be loaded, so defaults are used: ${errorText(err)}`);
    return problems;
  }
  if (isMainWindow && !sync.read_only) {
    try {
      if ((await moveKeysToDevice()) && sync.enabled) {
        // In the bell, which syncs: other devices have to add their keys again
        await createNotification({
          type: "ai_keys",
          title: "AI keys no longer sync",
          body: "They are now kept on one device only. If AI has no provider on another device, add it there under Settings, AI assistant.",
        });
      }
    } catch (err) {
      // Runs again on the next start
      console.error("Couldn't move the AI keys out of the synced settings:", err);
    }
  }
  return problems;
}

type Startup =
  | { stage: "opening" }
  | { stage: "failed"; error: unknown }
  | { stage: "open"; problems: string[] };

function AppWrapper() {
  const [startup, setStartup] = useState<Startup>({ stage: "opening" });
  const [attempt, setAttempt] = useState(0);
  const [useOldCopy, setUseOldCopy] = useState(false);
  const readOnly = useSyncStore((s) => s.read_only);

  useEffect(() => {
    let current = true;
    setStartup({ stage: "opening" });
    boot().then(
      (problems) => current && setStartup({ stage: "open", problems }),
      (error) => {
        console.error("Couldn't open the database:", error);
        if (current) setStartup({ stage: "failed", error });
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  if (startup.stage === "opening") return <SplashScreen />;

  if (startup.stage === "failed") {
    return (
      <StartupScreen
        title="Badami couldn't open your data"
        description="Nothing was deleted. Try again, or restart your computer if another copy of Badami is still running."
        details={errorText(startup.error)}
      >
        <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      </StartupScreen>
    );
  }

  if (isMainWindow && readOnly && !useOldCopy) {
    return <MissingSyncedData onUseOldCopy={() => setUseOldCopy(true)} />;
  }

  if (isMainWindow && startup.problems.length > 0) {
    return (
      <StartupScreen
        title="Badami opened with a problem"
        description="Your data is still there, but some features may not work. Restart Badami to try again."
        details={startup.problems.join("\n\n")}
      >
        <Button onClick={() => setStartup({ stage: "open", problems: [] })}>Continue</Button>
      </StartupScreen>
    );
  }

  return (
    <ErrorBoundary label="Badami">
      <RouterProvider router={router} />
    </ErrorBoundary>
  );
}

/** Goes away by itself as soon as the synced database has been downloaded. */
function MissingSyncedData({ onUseOldCopy }: { onUseOldCopy: () => void }) {
  const syncing = useSyncStore((s) => s.status === "syncing");
  const error = useSyncStore((s) => s.error);
  return (
    <StartupScreen
      title="Your synced data isn't on this device yet"
      description="It has to be downloaded again, and the sync server can't be used right now. You can look at the local copy from before sync was turned on. It may be old, and changes to it are turned off."
      details={error}
    >
      <Button loading={syncing} onClick={() => void syncNow()}>
        {syncing ? "Connecting..." : "Try again"}
      </Button>
      <Button variant="outline" onClick={onUseOldCopy}>
        View the old copy
      </Button>
    </StartupScreen>
  );
}

function StartupScreen({
  title,
  description,
  details,
  children,
}: {
  title: string;
  description: string;
  details: string | null;
  /** Buttons */
  children: ReactNode;
}) {
  const [note, setNote] = useState("");

  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(`${title}\n${details}`);
      setNote("Copied");
    } catch {
      setNote("Couldn't copy. Select the text above instead.");
    }
  };
  const openDataFolder = async () => {
    try {
      await invoke("open_data_folder");
      setNote("");
    } catch (err) {
      setNote(errorText(err));
    }
  };

  return (
    <div role="alert" className="bg-aura h-screen overflow-y-auto text-foreground">
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <Art name="repair" className="size-40" />
        <div className="max-w-md space-y-1.5">
          <h1 className="font-display text-2xl font-bold">{title}</h1>
          <p className="text-sm text-ink-2">{description}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {children}
          <Button variant="ghost" onClick={() => void openDataFolder()}>
            Open data folder
          </Button>
        </div>
        {details && (
          <details className="w-full max-w-md text-xs text-muted-foreground">
            <summary className="cursor-pointer">Details</summary>
            <pre className="elev-card mt-2 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words rounded-xl bg-card p-3 text-left font-mono text-xs">
              {details}
            </pre>
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => void copyDetails()}>
              Copy details
            </Button>
          </details>
        )}
        <p role="status" className="min-h-4 text-xs text-muted-foreground">
          {note}
        </p>
      </div>
    </div>
  );
}

const SLOW_AFTER_MS = 10_000;

function SplashScreen() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      className="bg-aura flex h-screen flex-col items-center justify-center gap-5 p-8 text-foreground"
    >
      <div className="flex flex-col items-center gap-3">
        <AppLogo tileClassName="size-20" />
        <span aria-hidden className="font-display text-2xl font-bold">
          badami
        </span>
      </div>
      <span className="flex items-center gap-2 text-center text-sm text-ink-2">
        <Spinner className="text-primary" />
        {slow ? "Still opening your data. This can take longer after an update." : "Opening your data"}
      </span>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <AppWrapper />
      </TooltipProvider>
    </MotionConfig>
  </React.StrictMode>,
);
