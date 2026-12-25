import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useTabActive } from "@/components/layout/TabActive";
import { cn } from "@/lib/utils";

/**
 * Dialog of the database client. It hides together with its app tab, and can't
 * be closed while `busy`. Keep state in the caller: the content unmounts while
 * hidden.
 */
export function DbDialog({
  title,
  icon,
  busy,
  onClose,
  footer,
  className,
  children,
}: {
  title: string;
  icon?: ReactNode;
  busy?: boolean;
  onClose: () => void;
  footer: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const { isActive } = useTabActive();
  return (
    <Dialog
      open={isActive}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={!busy}
        className={cn("flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0", className)}
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3.5">
          {icon}
          <DialogTitle className="truncate pr-8 text-sm font-medium">{title}</DialogTitle>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">{children}</div>
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
          {footer}
        </div>
      </DialogContent>
    </Dialog>
  );
}
