import { Component, Fragment, useState, type ErrorInfo, type ReactNode } from "react";
import { ChevronRight, Home, RefreshCw, RotateCcw } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Collapse } from "@/components/ui/motion";
import { flushAllAutosaves } from "@/lib/autosave";
import { errorText } from "@/lib/errors";
import { useAppTabStore } from "@/stores/appTabStore";
import { cn } from "@/lib/utils";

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

  // Going to the page that just crashed would not help
  const crashedOnHome = useAppTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.type === "home");

  const handleLeave = () => {
    useAppTabStore.getState().openPath(crashedOnHome ? "/planning" : "/home");
    // The view that crashed gets a fresh start when the user comes back
    onRetry();
  };

  return (
    <div
      role="alert"
      className={cn(
        "motion-page flex h-full flex-col items-center gap-4 overflow-y-auto text-center [justify-content:safe_center]",
        compact ? "p-6" : "min-h-[240px] p-8",
      )}
    >
      <Art name="repair" className={compact ? "size-32" : "size-40"} />
      <div className="max-w-md space-y-1.5">
        <h2 className="font-display text-2xl leading-8 font-bold text-balance text-foreground">
          {unsaved ? "Some edits couldn't be saved" : label ? `Something went wrong in ${label}` : "Something went wrong"}
        </h2>
        <p className="text-sm text-ink-2">
          {unsaved
            ? "They are lost when you reload. Copy what you need first."
            : "Try again first. If that doesn't help, reload the app. What you saved is safe."}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button onClick={onRetry}>
          <RotateCcw />
          Try again
        </Button>
        <Button
          variant={unsaved ? "danger" : "secondary"}
          loading={saving}
          onClick={() => void handleReload()}
        >
          <RefreshCw />
          {saving ? "Saving your edits" : unsaved ? "Reload anyway" : "Reload app"}
        </Button>
        <Button variant="ghost" onClick={handleLeave}>
          <Home />
          {crashedOnHome ? "Go to Planning" : "Go to Home"}
        </Button>
      </div>
      <DetailsRow text={errorText(error)} />
    </div>
  );
}

/** The untouched message, closed at first */
export function DetailsRow({ text, copied = text }: { text: string; copied?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="elev-card w-full max-w-md shrink-0 rounded-2xl bg-card p-1.5 text-left">
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex h-8 flex-1 items-center gap-2 rounded-xl px-2.5 text-[13px] font-semibold text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className={cn("size-4 transition-transform duration-200 ease-out-quint", open && "rotate-90")} />
          Details
        </button>
        {open && (
          <CopyButton label="Copy details" text={copied}>
            Copy details
          </CopyButton>
        )}
      </div>
      <Collapse open={open}>
        <pre className="max-h-40 overflow-auto px-2.5 pt-1 pb-2 font-mono text-xs break-words whitespace-pre-wrap text-ink-2 select-text">
          {text}
        </pre>
      </Collapse>
    </div>
  );
}
