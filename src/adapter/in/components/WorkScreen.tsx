import { type ReactNode, useLayoutEffect, useRef } from "react"
import { Button } from "@/adapter/in/ui/button"
import { ArrowLeftIcon } from "@/adapter/in/ui/icons"

// The frame of a work screen. It occupies the area below the detail pane heading in place of the
// tabs.
// On open, focus moves to the title. The opener (DetailPane) decides where focus goes on return.
export function WorkScreen({
  title,
  backLabel,
  onBack,
  children,
}: {
  title: string
  // Where Back leads ("Back to Deployment web")
  backLabel: string
  onBack: () => void
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => heading.current?.focus(), [])
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b px-3 py-1.5">
        <Button
          variant="outline"
          size="sm"
          title={backLabel}
          className="max-w-1/2 min-w-0 shrink-0"
          onClick={onBack}
        >
          <ArrowLeftIcon />
          <span className="truncate">{backLabel}</span>
        </Button>
        <h3
          ref={heading}
          tabIndex={-1}
          className="min-w-0 truncate text-sm font-medium outline-none"
        >
          {title}
        </h3>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4 text-sm">{children}</div>
    </section>
  )
}
