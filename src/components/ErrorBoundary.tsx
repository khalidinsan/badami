import { Component, Fragment, useState, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Home, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { flushAllAutosaves } from "@/lib/autosave";
import { errorText } from "@/lib/errors";
import { useAppTabStore } from "@/stores/appTabStore";

interface Props {
  children: ReactNode;
  /** Optional label shown in the fallback (e.g. tab name) */
  label?: string;
  /** Called when user clicks "Try again" — remounts children */
  onReset?: () => void;
  /** Compact layout for embedding inside a tab panel */
  compact?: boolean;
}

interface State {
  error: unknown;
  failed: boolean;
  resetKey: number;
}

/** A save that never ends must not keep the user on this screen. */
const FLUSH_TIMEOUT_MS = 5_000;

function savePendingEdits(): Promise<boolean> {
  return Promise.race([
    flushAllAutosaves().catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS)),
  ]);
}

/**
 * Catches render errors so one broken tab/page cannot blank the whole app.
 * Especially important with tab keep-alive + TanStack Router hooks that throw
 * "Invariant failed" when their route is no longer the active match.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, failed: false, resetKey: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(
      `[ErrorBoundary${this.props.label ? `:${this.props.label}` : ""}]`,
      error,
      info.componentStack,
    );
  }

  private handleReset = () => {
    this.props.onReset?.();
    this.setState((s) => ({ error: null, failed: false, resetKey: s.resetKey + 1 }));
  };

  render() {
    if (this.state.failed) {
      return (
        <CrashScreen
          error={this.state.error}
          label={this.props.label}
          compact={this.props.compact}
          onRetry={this.handleReset}
        />
      );
    }

    // resetKey forces children to remount after "Try again"
    return <Fragment key={this.state.resetKey}>{this.props.children}</Fragment>;
  }
}

/** Shown instead of a view that crashed. */
export function CrashScreen({
  error,
  label,
  compact,
  onRetry,
}: {
  error: unknown;
  label?: string;
  compact?: boolean;
  onRetry: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState(false);

  const handleReload = async () => {
    if (!unsaved) {
      setSaving(true);
      const saved = await savePendingEdits();
      setSaving(false);
      if (!saved) {
        setUnsaved(true);
        return;
      }
    }
    window.location.reload();
  };

  const handleGoHome = () => {
    useAppTabStore.getState().openPath("/planning");
    // The view that crashed gets a fresh start when the user comes back
    onRetry();
  };

  return (
    <div
      role="alert"
      className={
        compact
          ? "flex h-full flex-col items-center justify-center gap-4 p-6 text-center"
          : "flex h-full min-h-[240px] flex-col items-center justify-center gap-4 p-8 text-center"
      }
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10">
        <AlertTriangle className="h-6 w-6 text-destructive" />
      </div>
      <div className="max-w-md space-y-1.5">
        <h2 className="text-sm font-semibold text-foreground">
          {label ? `Something went wrong in ${label}` : "Something went wrong"}
        </h2>
        <p className="text-xs text-muted-foreground">
          {unsaved
            ? "Some recent edits could not be saved. They are lost when you reload."
            : "Try again first. If that doesn't help, reload the app. Your saved data is safe."}
        </p>
        <p className="mt-2 break-all rounded-md bg-muted/50 px-2 py-1.5 font-mono text-[10px] text-muted-foreground/80">
          {errorText(error)}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button size="sm" className="gap-1.5" onClick={onRetry}>
          <RotateCcw className="h-3.5 w-3.5" />
          Try again
        </Button>
        <Button
          size="sm"
          variant={unsaved ? "destructive" : "outline"}
          className="gap-1.5"
          disabled={saving}
          onClick={() => void handleReload()}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {saving ? "Saving edits..." : unsaved ? "Reload anyway" : "Reload app"}
        </Button>
        <Button size="sm" variant="ghost" className="gap-1.5" onClick={handleGoHome}>
          <Home className="h-3.5 w-3.5" />
          Go to Planning
        </Button>
      </div>
    </div>
  );
}
