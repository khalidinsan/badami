import { useState, type ComponentProps, type ReactNode } from "react";
import { Check, Copy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFlash } from "@/components/ui/motion";
import { errorText } from "@/lib/errors";

/** Copies, and says so for 1.2 s at the place itself. No toast. */
export function useCopied() {
  const [answered, flash] = useFlash();
  const [error, setError] = useState<unknown>(null);
  const copy = async (text: string | (() => string | Promise<string>)) => {
    try {
      await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
      setError(null);
    } catch (err) {
      console.error("Couldn't copy", err);
      setError(err);
    }
    flash();
  };
  const failed = answered && error !== null;
  return { copied: answered && !failed, failed, error, copy };
}

/** The icon turns into a check. With `children` the words change too: "Copied". */
export function CopyButton({
  text,
  label,
  children,
  size,
  variant = "ghost",
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "children"> & {
  /** Give a function for a secret, so it is read only when needed */
  text: string | (() => string | Promise<string>);
  /** What is copied, such as "Copy path" */
  label: string;
  children?: ReactNode;
}) {
  const { copied, failed, error, copy } = useCopied();
  const answer = copied ? "Copied" : failed ? "Couldn't copy" : null;
  return (
    <Button
      type="button"
      variant={variant}
      size={size ?? (children ? "sm" : "icon-sm")}
      title={failed ? errorText(error) : undefined}
      {...props}
      aria-label={children ? undefined : (answer ?? label)}
      onClick={() => void copy(text)}
    >
      {copied ? (
        <Check key="check" className="motion-mark text-success-ink" />
      ) : failed ? (
        <X key="x" className="motion-mark text-danger-ink" />
      ) : (
        <Copy />
      )}
      {children && (answer ?? children)}
      {!children && <span role="status" className="sr-only">{answer}</span>}
    </Button>
  );
}
