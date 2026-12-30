import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"
import { cn } from "cn"
import type * as React from "react"

// Every component's props are only the standard attributes of the HTML element and the props this
// component defines.
// Exposing Base UI's props type as is would let the screen side depend on Base UI-specific props.

// The selected tab is held by the parent (value and onValueChange). Only horizontal orientation is
// handled.
function Tabs({
  className,
  value,
  onValueChange,
  ...props
}: Omit<React.ComponentProps<"div">, "defaultValue"> & {
  value: string
  onValueChange: (value: string) => void
}) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation="horizontal"
      value={value}
      onValueChange={(next) => onValueChange(String(next))}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  )
}

function TabsList({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg bg-muted p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8",
        className,
      )}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "value"> & { value: string }) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground data-active:shadow-sm [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-field/30 dark:data-active:text-foreground",
        className,
      )}
      {...props}
    />
  )
}

// With keepMounted, the content stays while not selected (typed values and scroll position are not
// lost).
function TabsContent({
  className,
  ...props
}: React.ComponentProps<"div"> & { value: string; keepMounted?: boolean }) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      // Tab stops once before the content. An inner ring shows where you are.
      className={cn(
        "flex-1 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
