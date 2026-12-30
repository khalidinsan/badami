import { useState, useEffect, useRef } from "react";
import { Zap, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { testConnection, type ConnectionSettings, type TestResult } from "@/lib/dbConnections";
import { cn } from "@/lib/utils";

interface TestConnectionButtonProps {
  /** Missing for a new connection. Finds the saved password when none was typed. */
  connectionId?: string;
  settings: ConnectionSettings;
  password: string;
  onResult: (result: TestResult | null) => void;
}

export function TestConnectionButton({
  connectionId,
  settings,
  password,
  onResult,
}: TestConnectionButtonProps) {
  const [testing, setTesting] = useState(false);

  const run = useRef(0);

  // A result only counts for the settings it was tested with
  const tested = JSON.stringify([settings, password]);
  useEffect(() => {
    run.current++;
    setTesting(false);
    onResult(null);
  }, [tested, onResult]);

  const handleTest = async () => {
    const current = ++run.current;
    setTesting(true);
    onResult(null);
    const result = await testConnection(connectionId, settings, password || null);
    if (run.current !== current) return;
    onResult(result);
    setTesting(false);
  };

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleTest}
      disabled={testing}
    >
      {testing ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <Zap className="mr-1.5 h-3.5 w-3.5" />
      )}
      {testing ? "Testing..." : "Test connection"}
    </Button>
  );
}

// Exported separately so the parent can place it wherever it wants
export function TestConnectionResult({ result }: { result: TestResult | null }) {
  if (!result) return null;
  return (
    <div
      className={cn(
        "flex max-h-32 items-start gap-1.5 overflow-y-auto rounded-md border px-3 py-1.5 text-xs",
        result.success
          ? "border-green-500/30 bg-green-500/10 text-green-600 dark:text-green-400"
          : "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
      )}
    >
      {result.success ? (
        <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0" />
      ) : (
        <XCircle className="mt-px h-3.5 w-3.5 shrink-0" />
      )}
      <span className="min-w-0 break-words">{result.message}</span>
      {result.success && (
        <span className="shrink-0 text-muted-foreground">({result.latency_ms}ms)</span>
      )}
    </div>
  );
}
