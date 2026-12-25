import { useState, useEffect } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  onCopy: () => Promise<void>;
  /** What is copied, such as "password" */
  label: string;
  className?: string;
}

export function CopyButton({ onCopy, label, className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await onCopy();
      setCopied(true);
      toast.success(`Copied ${label}`, { description: "The clipboard is cleared in 30 seconds." });
    } catch (err) {
      toastError(`Couldn't copy ${label}`, err);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      className={cn(
        "flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground",
        className,
      )}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-green-500" />
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
