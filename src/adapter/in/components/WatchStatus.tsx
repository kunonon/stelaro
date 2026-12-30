import { type RefObject, useState } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import type { ClusterWatch } from "@/adapter/in/hooks/watch-store"
import { Button } from "@/adapter/in/ui/button"
import { WarningIcon, WatchIcon } from "@/adapter/in/ui/icons"
import { Popover } from "@/adapter/in/ui/popover"

// The watch status of this tab, placed on the connection row. Shown only while watching. Press it
// to show the scope, the last successful read time and why reading fails.
export function WatchStatus({
  watch,
  fallback,
  onStop,
  onResume,
}: {
  watch: ClusterWatch
  // Where to move focus, since stopping removes the whole component
  fallback: RefObject<HTMLButtonElement | null>
  onStop: () => void
  // Starts a stopped watch again
  onResume: () => void
}) {
  const [open, setOpen] = useState(false)
  const { namespace, lastRead, failures, error, gaps, stopped } = watch
  const starting = stopped === null && lastRead === null && failures === 0
  const trouble = stopped !== null || failures > 0 || gaps !== ""
  const label = stopped
    ? "Watching stopped"
    : starting
      ? "Starting to watch"
      : "Watching"
  return (
    <Popover
      label={label}
      align="end"
      className="w-80 gap-2"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          variant="outline"
          size="sm"
          className={trouble ? "text-warning" : undefined}
        >
          {trouble ? <WarningIcon /> : <WatchIcon />}
          {label}
        </Button>
      }
    >
      {starting ? (
        <Loading label="Reading the workloads for the first time…" />
      ) : (
        <p className="wrap-anywhere">
          {stopped
            ? stopped.signIn
              ? "Sign-in is required, so new failures are not noticed. Watching continues after you reconnect."
              : "The cluster could not be read, so new failures are not noticed."
            : `New failures in ${namespace === null ? "this cluster" : `namespace ${namespace}`} are counted on the tab and sent as a notification.`}
        </p>
      )}
      {error || stopped?.error ? (
        <p className="text-xs wrap-anywhere text-destructive">
          {stopped
            ? stopped.error
            : `Could not read it the last time. Trying again. ${error}`}
        </p>
      ) : null}
      {gaps && (
        <p className="text-xs wrap-anywhere text-warning">
          {`Failures of these are not noticed. ${gaps}`}
        </p>
      )}
      {lastRead !== null && (
        <p className="text-xs text-muted-foreground">
          {`Last read ${dayTime(lastRead, Date.now())}`}
        </p>
      )}
      {!stopped && (
        <p className="text-xs text-muted-foreground">
          Reads about once a minute, even while this tab is hidden or its
          auto-refresh is paused.
        </p>
      )}
      <div className="flex justify-end gap-2">
        {stopped && (
          <Button variant="outline" size="sm" onClick={onResume}>
            Watch again
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            fallback.current?.focus()
            onStop()
          }}
        >
          Stop Watching
        </Button>
      </div>
    </Popover>
  )
}
