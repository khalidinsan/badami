import type { ReactNode } from "react";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { useTabActive } from "@/components/layout/TabActive";
import type { IconLike } from "@/components/ui/plate";

/**
 * Dialog of the database client. It hides together with its app tab, and can't
 * be closed while `busy`. Keep state in the caller: the content unmounts while
 * hidden.
 */
export function DbDialog({
  title,
  description,
  icon,
  busy,
  onClose,
  size = "lg",
  height,
  top,
  above,
  left,
  footer,
  className,
  children,
}: {
  title: string;
  /** What it works on, in one line */
  description?: ReactNode;
  icon?: IconLike;
  busy?: boolean;
  onClose: () => void;
  size?: "sm" | "md" | "lg" | "xl" | "wide";
  /** Steady height of the body, for steps */
  height?: number;
  /** Between the head and the body, such as steps */
  top?: ReactNode;
  /** Between the body and the foot, such as an error */
  above?: ReactNode;
  /** Quiet actions at the left of the foot */
  left?: ReactNode;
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
        {...(!description && { "aria-describedby": undefined })}
        showCloseButton={!busy}
        size={size}
        stay
        className={className}
      >
        <DialogHead lead={icon} title={title} description={description} />
        {top && <div className="shrink-0 px-6 pb-3">{top}</div>}
        <DialogBody height={height} className="space-y-4">
          {children}
        </DialogBody>
        {above}
        <DialogFoot left={left}>{footer}</DialogFoot>
      </DialogContent>
    </Dialog>
  );
}
