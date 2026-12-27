import { type ReactNode, use, useEffect, useId, useRef } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { useFocusPanelOnRemoval } from "@/adapter/in/components/overview/focus-panel"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { StatusDot } from "@/adapter/in/ui/status-dot"

// The frame of an overview section. Open state is remembered per section ID only for the life of
// the tab. Content is not drawn while closed.
export function OverviewSection({
  id,
  title,
  count,
  summary,
  problem,
  readAt,
  initiallyOpen = false,
  error,
  children,
}: {
  // The same section gets the same ID even across kinds. For sections that read, it is the same as
  // the ID passed to the hook's isOpen.
  id: string
  title: string
  // A count shown to the right of the heading, also while open. Not included in the heading's name.
  count?: string
  // A summary shown to the right of the heading while closed, understandable without opening the
  // content
  summary?: string
  // A summary when the content has a problem ("2 missing"). Shown with a mark, also while open.
  problem?: string
  // When the content was read (milliseconds). Shown only while open.
  readAt?: number | null
  // Whether to open when the user has not chosen. Once true, it does not close even if it goes back
  // to false.
  initiallyOpen?: boolean
  // Why the content could not be read. When there is previously read content, it is shown along
  // with it. While closed, only the fact that it could not be read stays in the heading.
  error?: ReactNode
  children?: ReactNode
}) {
  const { isOpen, setOpen, keepOpen } = use(SectionStateContext)
  const section = useRef<HTMLElement>(null)
  useFocusPanelOnRemoval(section)
  const noteId = useId()
  useEffect(() => {
    if (initiallyOpen) keepOpen(id)
  }, [initiallyOpen, keepOpen, id])
  const open = isOpen(id, initiallyOpen)
  const failure = problem || (!open && error ? "Could not read" : "")
  const note = failure || (open ? "" : summary)
  return (
    // A marker for finding the heading and moving to it from another section
    <section ref={section} data-section={id}>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-3">
        <Disclosure
          open={open}
          onOpenChange={(next) => setOpen(id, next, initiallyOpen)}
          aria-describedby={count || note ? noteId : undefined}
          className="text-xs font-semibold text-muted-foreground uppercase"
        >
          {title}
        </Disclosure>
        {(count || note) && (
          <span
            id={noteId}
            className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          >
            {count && <span>{count}</span>}
            {failure && <StatusDot tone="failing" />}
            {note && (
              <span className={failure ? "text-destructive" : undefined}>
                {note}
              </span>
            )}
          </span>
        )}
        {open && readAt != null && (
          <span className="ml-auto text-xs text-muted-foreground">
            Read at {localTime(new Date(readAt).toISOString())}
          </span>
        )}
      </div>
      {open && error && (
        <p className="mb-1.5 break-words text-muted-foreground">{error}</p>
      )}
      {open && children}
    </section>
  )
}
