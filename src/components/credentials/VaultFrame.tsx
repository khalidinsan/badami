import type { ElementType, ReactNode } from "react";
import { motion } from "framer-motion";
import { Art } from "@/components/ui/art";
import { cn } from "@/lib/utils";

interface VaultFrameProps {
  /** Raises the shackle */
  open?: boolean;
  /** It was open a moment ago: the shackle closes first */
  closing?: boolean;
  /** For a dialog */
  small?: boolean;
  title: string;
  description: ReactNode;
  /** `DialogTitle` and `DialogDescription` in a dialog, so there is only one title */
  titleAs?: ElementType;
  descriptionAs?: ElementType;
  children?: ReactNode;
  className?: string;
}

/** The padlock with what it says, for unlocking and for setting the first password. */
export function VaultFrame({
  open = false,
  closing = false,
  small,
  title,
  description,
  titleAs: Title = "h2",
  descriptionAs: Description = "p",
  children,
  className,
}: VaultFrameProps) {
  return (
    <div className={cn("flex flex-col items-center text-center", className)}>
      <div
        className={cn(
          "relative [@media(max-height:600px)]:h-20 [@media(max-height:600px)]:w-[63px]",
          small ? "h-28 w-[88px]" : "h-48 w-[151px]",
        )}
      >
        <motion.div
          initial={false}
          animate={open ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.7 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="absolute -inset-8 rounded-full bg-almond/50 blur-3xl"
        />
        {/* Both pictures share one canvas, so they line up by themselves */}
        <motion.div
          initial={closing ? { y: "-14%" } : false}
          animate={{ y: open ? "-14%" : "0%" }}
          transition={open ? { type: "spring", stiffness: 480, damping: 18 } : { duration: 0.26, ease: "easeIn" }}
          className="absolute inset-0"
        >
          <Art name="vault-shackle" className="size-full" />
        </motion.div>
        <Art name="vault-body" className="absolute inset-0 size-full" />
      </div>
      <div aria-live="polite" className="mt-3 space-y-1.5">
        <Title className={cn("font-display font-bold text-balance [overflow-wrap:anywhere]", small ? "text-xl leading-6" : "text-[26px] leading-8")}>
          {title}
        </Title>
        <Description className={cn("text-ink-2", small ? "text-[13px]" : "text-sm")}>{description}</Description>
      </div>
      {children}
    </div>
  );
}
