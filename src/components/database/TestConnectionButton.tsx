import { useState, useEffect, useRef } from "react";
import { Zap, CheckCircle2, XCircle } from "lucide-react";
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
      onClick={handleTest}
      loading={testing}
    >
      <Zap />
      {testing ? "Testing" : "Test connection"}
    </Button>
  );
}

// Exported separately so the parent can place it wherever it wants
export function TestConnectionResult({ result }: { result: TestResult | null }) {
  if (!result) return null;
  return (
    <div
      role={result.success ? "status" : "alert"}
      className={cn(
        "flex max-h-32 items-start gap-2 overflow-y-auto rounded-xl px-3 py-2 text-[13px]",
        result.success ? "bg-success-soft text-success-ink" : "bg-danger-soft text-danger-ink",
      )}
    >
      {result.success ? (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
      ) : (
        <XCircle className="mt-0.5 size-4 shrink-0" />
      )}
      <span className="min-w-0 break-words">{result.message}</span>
      {result.success && (
        <span className="shrink-0 font-mono text-xs leading-5">{result.latency_ms} ms</span>
      )}
    </div>
  );
}
