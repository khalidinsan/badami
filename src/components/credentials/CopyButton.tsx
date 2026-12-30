import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copySecret } from "./copySecret";

interface CopyButtonProps {
  /** The value, or how to get it */
  value: string | (() => Promise<string>);
  /** What is copied, such as "password" */
  label: string;
  /** Words beside the icon */
  text?: string;
  /** Answers with a green check only, for tight rows */
  compact?: boolean;
  onCopied?: () => void;
  className?: string;
}

export function CopyButton({ value, label, text, compact, onCopied, className }: CopyButtonProps) {
  // When it was copied, so copying again starts the time over
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copied = copiedAt !== null;

  useEffect(() => {
    if (copiedAt === null) return;
    const timer = setTimeout(() => setCopiedAt(null), 1500);
    return () => clearTimeout(timer);
  }, [copiedAt]);

  const words = copied && !compact ? "Copied" : text;
  const name = copied ? `Copied ${label}` : `Copy ${label}`;
  return (
    <Button
      type="button"
      variant="ghost"
      size={words ? "sm" : "icon-sm"}
      aria-label={name}
      title={name}
      onClick={async () => {
        if (!(await copySecret(value, label))) return;
        setCopiedAt(Date.now());
        onCopied?.();
      }}
      className={cn(
        copied &&
          "bg-success-soft text-success-ink hover:bg-success-soft hover:text-success-ink",
        className,
      )}
    >
      {copied ? (
        <motion.span
          initial={{ scale: 0.4 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 480, damping: 18 }}
        >
          <Check />
        </motion.span>
      ) : (
        <Copy />
      )}
      {words}
    </Button>
  );
}
