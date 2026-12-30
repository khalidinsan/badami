import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFlash } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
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
  /** The main button of a dialog */
  main?: boolean;
  disabled?: boolean;
  onCopied?: () => void;
  className?: string;
}

/** Copies a secret, which leaves the clipboard after 30 seconds. The button itself says that it worked. */
export function CopyButton({ value, label, text, compact, main, disabled, onCopied, className }: CopyButtonProps) {
  const [copied, flash] = useFlash();
  const words = copied && !compact ? "Copied" : text;
  return (
    <Tip label={copied ? "Copied. The clipboard clears in 30 seconds." : `Copy ${label}`}>
      <Button
        type="button"
        variant={main ? "default" : "ghost"}
        size={main ? "default" : words ? "sm" : "icon-sm"}
        disabled={disabled}
        aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
        onClick={async () => {
          if (!(await copySecret(value, label, { quiet: true }))) return;
          flash();
          onCopied?.();
        }}
        className={cn(
          copied && !main && "bg-success-soft text-success-ink hover:bg-success-soft hover:text-success-ink",
          className,
        )}
      >
        {copied ? <Check key="check" className="motion-mark" /> : <Copy />}
        {words}
      </Button>
    </Tip>
  );
}
