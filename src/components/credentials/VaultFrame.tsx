import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { Art } from "@/components/ui/art";
import { cn } from "@/lib/utils";

interface VaultFrameProps {
  /** Raises the shackle */
  open?: boolean;
  title: string;
  description: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** The padlock with what it says, for unlocking and for setting the first password. */
export function VaultFrame({ open = false, title, description, children, className }: VaultFrameProps) {
  return (
    <div className={cn("flex flex-col items-center text-center", className)}>
      <div className="relative h-48 w-[151px] [@media(max-height:600px)]:h-20 [@media(max-height:600px)]:w-[63px]">
        <motion.div
          initial={false}
          animate={open ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.7 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="absolute -inset-8 rounded-full bg-almond/50 blur-3xl"
        />
        {/* Both pictures share one canvas, so they line up by themselves */}
        <motion.div
          initial={false}
          animate={{ y: open ? "-14%" : "0%" }}
          transition={{ type: "spring", stiffness: 480, damping: 18 }}
          className="absolute inset-0"
        >
          <Art name="vault-shackle" className="size-full" />
        </motion.div>
        <Art name="vault-body" className="absolute inset-0 size-full" />
      </div>
      <div aria-live="polite" className="mt-3 space-y-1.5">
        <h2 className="font-display text-[26px] leading-8 font-bold">{title}</h2>
        <p className="text-sm text-ink-2">{description}</p>
      </div>
      {children}
    </div>
  );
}
