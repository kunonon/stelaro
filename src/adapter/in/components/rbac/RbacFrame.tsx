import type { ReactNode } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { Button } from "@/adapter/in/ui/button"

// The frame of an answer derived from RBAC. The range not evaluated and what could not be read are
// written before the answer.
export function RbacFrame({
  note,
  gaps,
  loading,
  ready,
  readAt,
  onRefresh,
  children,
}: {
  note: string
  gaps: readonly string[]
  loading: boolean
  // Whether it was read at least once
  ready: boolean
  readAt: number | null
  // Passed only on screens where the detail pane's Refresh is not visible
  onRefresh?: () => void
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-5 text-sm">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
          <p>{note}</p>
          {readAt !== null && (
            <span className="ml-auto text-xs">
              Read at {localTime(new Date(readAt).toISOString())}
            </span>
          )}
          {onRefresh && (
            <Button
              variant="outline"
              size="xs"
              disabled={loading}
              focusableWhenDisabled
              onClick={onRefresh}
            >
              Refresh
            </Button>
          )}
          {ready && loading && <Loading label="Reading again…" />}
        </div>
        {/* That something is missing is known only after reading, so it is announced */}
        <div role="status" className="break-words">
          {gaps.length > 0 && (
            <>
              <p className="font-medium text-warning">
                Incomplete: not everything could be read
              </p>
              {gaps.map((gap) => (
                <p key={gap} className="text-muted-foreground">
                  {gap}
                </p>
              ))}
            </>
          )}
        </div>
      </div>
      {ready
        ? children
        : loading && <Loading label="Reading roles and bindings…" />}
    </div>
  )
}

// A block with a heading. If not fully read, the heading says so too.
export function RbacBlock({
  title,
  incomplete,
  children,
}: {
  title: string
  incomplete: boolean
  children: ReactNode
}) {
  return (
    <section>
      <h4 className="mb-1.5 flex flex-wrap items-center gap-x-3 text-xs font-semibold text-muted-foreground">
        {title}
        {incomplete && (
          <span className="font-normal text-warning">Incomplete</span>
        )}
      </h4>
      {children}
    </section>
  )
}
