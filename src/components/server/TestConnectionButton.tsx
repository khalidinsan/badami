import { useState } from "react";
import { Loader2, CheckCircle2, XCircle, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { classifyConnectionError } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";

interface TestConnectionButtonProps {
  /** Try to log in. Rejects when that fails. */
  onTest: () => Promise<void>;
  disabled?: boolean;
}

/** Keeps the result until it is remounted. Change its `key` when the settings change. */
export function TestConnectionButton({ onTest, disabled }: TestConnectionButtonProps) {
  const [status, setStatus] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [error, setError] = useState<ReturnType<typeof classifyConnectionError> | null>(null);

  const handleTest = async () => {
    setStatus("testing");
    setError(null);
    try {
      await onTest();
      setStatus("success");
    } catch (err) {
      setError(classifyConnectionError(err));
      setStatus("error");
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn(
          "h-8 gap-2 text-xs",
          status === "success" && "border-green-500/50 text-green-600",
          status === "error" && "border-red-500/50 text-red-600",
        )}
        onClick={handleTest}
        disabled={disabled || status === "testing"}
      >
        {status === "testing" && <Loader2 className="h-3 w-3 animate-spin" />}
        {status === "success" && <CheckCircle2 className="h-3 w-3" />}
        {status === "error" && <XCircle className="h-3 w-3" />}
        {status === "idle" && <Wifi className="h-3 w-3" />}
        {status === "testing" ? "Testing..." : status === "idle" ? "Test connection" : "Test again"}
      </Button>
      {status === "success" && (
        <p role="status" className="text-[11px] text-green-600">
          Connected and logged in.
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-[11px] text-red-500">
          {error.title}. {error.detail}
        </p>
      )}
    </div>
  );
}
