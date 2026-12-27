import { cn } from "cn"
import type * as React from "react"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"

// The heading of collapsible content. Not rendering closed content is the caller's job.
// Words added to the heading (such as counts) are not part of the heading's name. The caller places
// them next to it and links them with aria-describedby.
export function Disclosure({
  open,
  onOpenChange,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"button">, "onClick" | "type"> & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <h3 className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          "-ml-1 flex items-center gap-1 rounded-sm pr-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
        onClick={() => onOpenChange(!open)}
        {...props}
      >
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
        <span>{children}</span>
      </button>
    </h3>
  )
}
