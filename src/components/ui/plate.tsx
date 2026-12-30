import { createElement, isValidElement, type ComponentType, type ReactElement } from "react";
import { cn } from "@/lib/utils";

/** `Trash2`, or an element such as a coloured dot */
export type IconLike = ComponentType<{ className?: string }> | ReactElement;

export const renderIcon = (icon: IconLike) => (isValidElement(icon) ? icon : createElement(icon));

export type Tone = "blue" | "neutral" | "success" | "warning" | "danger" | "almond";

export const TONE: Record<Tone, string> = {
  blue: "bg-blue-soft text-blue-ink",
  neutral: "bg-track text-ink-2",
  success: "bg-success-soft text-success-ink",
  warning: "bg-warning-soft text-warning-ink",
  danger: "bg-danger-soft text-danger-ink",
  almond: "bg-almond-soft text-almond-ink",
};

const SIZES = {
  sm: "size-8 rounded-[10px] [&>svg]:size-4",
  md: "size-10 rounded-xl [&>svg]:size-5",
  lg: "size-12 rounded-2xl [&>svg]:size-[22px]",
};

/** An icon on a soft square: what something is about, in its tone. */
export function Plate({
  icon,
  tone = "blue",
  size = "sm",
  className,
}: {
  icon: IconLike;
  tone?: Tone;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <span aria-hidden className={cn("grid shrink-0 place-items-center", SIZES[size], TONE[tone], className)}>
      {renderIcon(icon)}
    </span>
  );
}
