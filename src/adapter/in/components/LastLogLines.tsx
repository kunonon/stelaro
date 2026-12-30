import { useLayoutEffect, useRef } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import type { LastLinesRead } from "@/adapter/in/hooks/useLastLines"
import { AnsiText } from "@/adapter/in/ui/ansi-text"
import { runOfLines } from "@/domain/last-lines"
import type { RunTimes } from "@/domain/overview"
import { plural } from "@/domain/plural"

const OTHER_RUN = {
  same: "",
  later:
    " The container has restarted since: these lines are from a later run than the one above.",
  earlier: " These lines are from an earlier run than the one above.",
}

// Tail of the log of the finished run. Which run a line belongs to is checked from the line time
// and the run time shown above.
export function LastLogLines({
  container,
  read,
  times,
}: {
  container: string
  read: LastLinesRead
  times: RunTimes
}) {
  const box = useRef<HTMLElement>(null)
  // The reason for a crash is often in the last lines, so show the end if it does not fit the
  // frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once, when read
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [read])
  if (read.state === "reading")
    return <Loading label="Reading the last lines…" />
  if (read.state === "failed")
    return (
      <p role="alert" className="wrap-anywhere text-destructive">
        Could not read the last lines: {read.reason}
      </p>
    )
  const { lines } = read
  return (
    <>
      <p role="status" className="text-xs text-muted-foreground">
        {lines.length === 0
          ? "No log lines were returned for the run that ended."
          : `Last ${plural(lines.length, "log line")} of the run that ended.${OTHER_RUN[runOfLines(lines, times)]}`}
      </p>
      {lines.length > 0 && (
        <section
          ref={box}
          aria-label={`Last log lines of ${container}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: make it scrollable with keys
          tabIndex={0}
          className="mt-1 max-h-96 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere select-text"
        >
          {lines.map(({ time, text }, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the order does not change after reading
            <div key={at}>
              {time && (
                <span className="text-muted-foreground">
                  {localTime(time)}{" "}
                </span>
              )}
              <AnsiText text={text} />
            </div>
          ))}
        </section>
      )}
    </>
  )
}
