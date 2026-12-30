import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTabActive } from "@/components/layout/TabActive";
import { serverErrorText } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";

interface FileDialogProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons */
  footer: ReactNode;
  onClose: () => void;
  /** A click beside it doesn't close it, because something would be lost */
  keep?: boolean;
  className?: string;
}

/**
 * A dialog of one file session. It waits, with what was typed, while another
 * session or page is on screen.
 */
export function FileDialog({ title, description, children, footer, onClose, keep, className }: FileDialogProps) {
  const { isActive } = useTabActive();
  return (
    <Dialog open={isActive} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn("flex max-h-[calc(100dvh-2rem)] flex-col", className)}
        aria-describedby={description ? undefined : ""}
        onInteractOutside={(e) => keep && e.preventDefault()}
        // Otherwise the first field or button gets it, whatever that is.
        onOpenAutoFocus={(e) => {
          const field = (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-autofocus]");
          if (!field) return;
          e.preventDefault();
          field.focus();
        }}
        // The list takes the focus back
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 pr-6 text-left">
          <DialogTitle className="break-words">{title}</DialogTitle>
          {description && <DialogDescription className="break-words">{description}</DialogDescription>}
        </DialogHeader>
        {/* Room for the focus rings, which would be cut off */}
        {children && <div className="-mx-2 min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-1">{children}</div>}
        <DialogFooter className="shrink-0 flex-row flex-wrap justify-end">{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface FormDialogProps extends Omit<FileDialogProps, "footer" | "keep"> {
  submitLabel: string;
  /** While it runs, such as "Creating" */
  busyLabel?: string;
  /** Throw to keep the dialog open with the reason. */
  onSubmit: () => void | Promise<void>;
  disabled?: boolean;
  destructive?: boolean;
  /** Buttons beside the main one */
  more?: ReactNode;
}

/** A dialog with one thing to do. Enter does it, once. */
export function FormDialog({
  submitLabel,
  busyLabel,
  onSubmit,
  disabled,
  destructive,
  more,
  onClose,
  children,
  ...dialog
}: FormDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const submit = async () => {
    if (running.current || disabled) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      if (mounted.current) onClose();
    } catch (err) {
      setError(serverErrorText(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <FileDialog
      {...dialog}
      keep
      onClose={() => !running.current && onClose()}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {more}
          <Button
            variant={destructive ? "destructive" : "default"}
            onClick={() => form.current?.requestSubmit()}
            loading={busy}
            disabled={disabled}
          >
            {busy ? (busyLabel ?? submitLabel) : submitLabel}
          </Button>
        </>
      }
    >
      <form
        ref={form}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {children}
        {error && (
          <p role="alert" className="text-[13px] break-words text-danger-ink">
            {error}
          </p>
        )}
        {/* Without a button in it, Enter only submits a form with one field. */}
        <button type="submit" hidden />
      </form>
    </FileDialog>
  );
}

/** A label above a field, with a hint or a problem under it */
export function Field({
  label,
  htmlFor,
  hint,
  problem,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  problem?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[13px] font-medium">
        {label}
      </label>
      {children}
      {problem ? (
        <p role="alert" className="text-xs text-danger-ink">
          {problem}
        </p>
      ) : (
        hint && <div className="text-xs text-muted-foreground">{hint}</div>
      )}
    </div>
  );
}

export const Path = ({ children }: { children: string }) => (
  <span className="font-mono text-[0.92em] break-all text-foreground">{children}</span>
);
