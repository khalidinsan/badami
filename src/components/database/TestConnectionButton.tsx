import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { testConnection, type ConnectionSettings, type TestResult } from "@/lib/dbConnections";

interface TestConnectionButtonProps {
  /** Missing for a new connection. Finds the saved password when none was typed. */
  connectionId?: string;
  settings: ConnectionSettings;
  password: string;
  result: TestResult | null;
  onResult: (result: TestResult | null) => void;
}

/** The answer takes the place of the link until something is edited. A press tests again. */
export function TestConnectionButton({
  connectionId,
  settings,
  password,
  result,
  onResult,
}: TestConnectionButtonProps) {
  const [testing, setTesting] = useState(false);

  const run = useRef(0);

  // A result only counts for the settings it was tested with
  const tested = JSON.stringify([connectionId, settings, password]);
  useEffect(() => {
    run.current++;
    setTesting(false);
    onResult(null);
  }, [tested, onResult]);

  const handleTest = async () => {
    const current = ++run.current;
    setTesting(true);
    onResult(null);
    const answer = await testConnection(connectionId, settings, password || null);
    if (run.current !== current) return;
    onResult(answer);
    setTesting(false);
  };

  if (testing) {
    return (
      <span role="status" className="flex h-9 items-center gap-2 px-3 text-[13px] font-semibold text-ink-2">
        <Spinner className="text-blue-ink" />
        Testing
      </span>
    );
  }
  if (!result) {
    return (
      <Button type="button" variant="ghost" className="text-blue-ink hover:text-blue-ink" onClick={() => void handleTest()}>
        <Plug />
        Test connection
      </Button>
    );
  }
  return (
    <Tip label="Test again">
      <Button
        type="button"
        variant="ghost"
        role="status"
        className={result.success ? "text-success-ink hover:text-success-ink" : "text-danger-ink hover:text-danger-ink"}
        onClick={() => void handleTest()}
      >
        {result.success ? <CircleCheck className="motion-mark" /> : <CircleX className="motion-mark" />}
        {result.success ? `Connected, ${result.latency_ms} ms` : "Couldn't connect"}
      </Button>
    </Tip>
  );
}
