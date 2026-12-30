import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";

export const iconButton =
  "rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  /** Such as "Copy message" */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch (err) {
      toastError("Couldn't copy", err);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={cn(iconButton, className)}
      aria-label={copied ? "Copied" : label}
      title={label}
    >
      {copied ? <Check className="h-3 w-3 text-green-500" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}
