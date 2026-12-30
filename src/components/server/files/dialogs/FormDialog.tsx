import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTabActive } from "@/components/layout/TabActive";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import type { IconLike } from "@/components/ui/plate";
import { explainRefusal } from "@/lib/serverErrors";

/** Who is signed in to the server, for what it refuses */
export const UsernameContext = createContext<string | undefined>(undefined);

interface FileDialogProps {
  /** An icon, or a `Plate` in another tone */
  lead: IconLike;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Above the buttons, so that it is always in sight */
  notice?: ReactNode;
  /** Quiet words at the left of the buttons */
  note?: ReactNode;
  /** Buttons */
  footer: ReactNode;
  onClose: () => void;
  /** A click beside it doesn't close it, because something would be lost */
  keep?: boolean;
  size?: "md" | "xl";
  /** Makes it a form that Enter sends */
  form?: { ref: React.Ref<HTMLFormElement>; onSubmit: () => void };
}

/** Focus the field that asks for it. "stem" selects a name without its ending, "all" everything. */
function focusField(root: HTMLElement): boolean {
  const field = root.querySelector<HTMLElement>("[data-autofocus]");
  if (!field) return false;
  if (field instanceof HTMLInputElement && field.dataset.autofocus) {
    const select = () => {
      const dot = field.dataset.autofocus === "stem" ? field.value.lastIndexOf(".") : 0;
      field.setSelectionRange(0, dot > 0 ? dot : field.value.length);
    };
    // The menu that opened this takes the focus once more while it fades out. The dialog gets it
    // back, and Radix then selects everything: so this comes after whatever gave the focus.
    field.addEventListener("focus", () => queueMicrotask(select));
  }
  field.focus();
  return true;
}

/**
 * A dialog of one file session. It waits, with what was typed, while another
 * session or page is on screen.
 */
export function FileDialog({
  lead,
  title,
  description,
  children,
  notice,
  note,
  footer,
  onClose,
  keep,
  size = "md",
  form,
}: FileDialogProps) {
  const { isActive } = useTabActive();
  const content = (
    <>
      <DialogHead lead={lead} title={title} description={description} />
      {children ? <DialogBody className="space-y-3.5">{children}</DialogBody> : <div className="h-3" />}
      <NoticeSlot className="px-6 pb-3">{notice}</NoticeSlot>
      <DialogFoot left={note && <span className="pl-2 text-xs text-muted-foreground">{note}</span>}>{footer}</DialogFoot>
    </>
  );
  return (
    <Dialog open={isActive} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size={size}
        stay={keep}
        {...(!description && { "aria-describedby": undefined })}
        // Otherwise the first field or button gets it, whatever that is.
        onOpenAutoFocus={(e) => {
          if (focusField(e.currentTarget as HTMLElement)) e.preventDefault();
        }}
        // The list takes the focus back
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        {form ? (
          <DialogForm ref={form.ref} onSubmit={form.onSubmit}>
            {content}
          </DialogForm>
        ) : (
          content
        )}
      </DialogContent>
    </Dialog>
  );
}

interface FormDialogProps extends Omit<FileDialogProps, "footer" | "keep" | "form" | "children" | "notice"> {
  submitLabel: string;
  /** While it runs, such as "Creating" */
  busyLabel?: string;
  /** Throw to keep the dialog open with the reason. */
  onSubmit: () => void | Promise<void>;
  /** Something is missing or wrong. A press shows it and does nothing else. */
  invalid?: boolean;
  /** Why it can't be done at all */
  warning?: ReactNode;
  /** `tried` is true once it was sent too early, so that empty fields say so */
  children: ReactNode | ((tried: boolean) => ReactNode);
}

/** A dialog with one thing to do. Enter does it, once. */
export function FormDialog({
  submitLabel,
  busyLabel,
  onSubmit,
  invalid,
  warning,
  onClose,
  children,
  ...dialog
}: FormDialogProps) {
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const username = useContext(UsernameContext);
  const running = useRef(false);
  const mounted = useRef(true);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const submit = async () => {
    if (running.current) return;
    if (invalid) {
      setTried(true);
      requestAnimationFrame(() => showFirstError(form.current));
      return;
    }
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      if (mounted.current) onClose();
    } catch (err) {
      setError(err);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const refusal = error !== null ? explainRefusal(error, { username }) : null;
  return (
    <FileDialog
      {...dialog}
      keep
      form={{ ref: form, onSubmit: () => void submit() }}
      onClose={() => !running.current && onClose()}
      notice={
        refusal ? (
          <Notice title="The server said no" raw={refusal.raw}>
            {refusal.text}
          </Notice>
        ) : (
          warning
        )
      }
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {busy ? (busyLabel ?? submitLabel) : submitLabel}
          </Button>
        </>
      }
    >
      {typeof children === "function" ? children(tried) : children}
    </FileDialog>
  );
}

export const Path = ({ children }: { children: string }) => (
  <span className="font-mono text-[0.92em] break-all">{children}</span>
);
