import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

/** Where the feel matters more than the number. Show the number beside it. */
export function Slider({
  value,
  onChange,
  label,
  className,
  ...props
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      value={[value]}
      onValueChange={([next]) => onChange(next)}
      className={cn("relative flex h-6 w-full touch-none items-center select-none data-[disabled]:opacity-50", className)}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1.5 w-full overflow-hidden rounded-full bg-track">
        <SliderPrimitive.Range className="bg-lead absolute h-full rounded-full" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label={label}
        className="block size-5 rounded-full bg-white shadow-[0_1px_2px_#0b143040,0_3px_10px_#0b143033] transition-[scale] duration-200 ease-out-quint outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring active:scale-110"
      />
    </SliderPrimitive.Root>
  );
}
