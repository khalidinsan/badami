import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The key of a button, inside it. The words of the button say what it does. */
export function ButtonKey({ children, onLead }: { children: ReactNode; onLead?: boolean }) {
  return (
    <kbd
      aria-hidden
      className={cn(
        "-mr-1 grid h-5 min-w-5 place-items-center rounded-[6px] px-1 font-sans text-[11px] leading-none font-semibold [&_svg]:size-3!",
        onLead ? "bg-white/20" : "bg-card/80",
      )}
    >
      {children}
    </kbd>
  );
}
