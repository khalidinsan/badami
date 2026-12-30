import * as React from "react"
import { motion } from "framer-motion"
import { Tabs as TabsPrimitive } from "radix-ui"

import { GLIDE } from "@/components/ui/motion"
import { cn } from "@/lib/utils"

/** The chosen tab, for the pill that glides to it */
const TabsContext = React.createContext<{ id: string; value?: string }>({ id: "" })

function Tabs({
  className,
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [own, setOwn] = React.useState(defaultValue)
  const current = value ?? own
  const id = React.useId()
  return (
    <TabsContext value={{ id, value: current }}>
      <TabsPrimitive.Root
        data-slot="tabs"
        value={current}
        onValueChange={(next) => {
          setOwn(next)
          onValueChange?.(next)
        }}
        className={cn("flex flex-col gap-2", className)}
        {...props}
      />
    </TabsContext>
  )
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "elev-card inline-flex h-[34px] w-fit items-center justify-center rounded-full bg-card p-[3px]",
        className
      )}
      {...props}
    />
  )
}

function TabsTrigger({ className, value, children, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const tabs = React.useContext(TabsContext)
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      value={value}
      className={cn(
        "relative inline-flex h-7 flex-1 items-center justify-center rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap text-ink-2 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:font-semibold data-[state=active]:text-blue-ink [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {tabs.value === value && (
        <motion.span
          layoutId={tabs.id}
          layoutDependency={value}
          className="absolute inset-0 rounded-full bg-blue-soft"
          transition={GLIDE}
        />
      )}
      <span className="relative inline-flex items-center gap-1.5">{children}</span>
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
