import { useCallback, useEffect, useRef, useState } from "react"
import type { Progress } from "@/adapter/in/hooks/read-scoped"
import { useAutoRefresh } from "@/adapter/in/hooks/useAutoRefresh"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { errorMessage } from "@/domain/error-text"
import type { ReadOutcome } from "@/port/cluster-api"

// When to read. open is when the section is opened, press only when refresh is called. Others read
// when shown, and then every interval after finishing.
export type ReadEvery = "open" | "10s" | "15s" | "30s" | "60s" | "press"

const INTERVALS: Record<ReadEvery, number | null> = {
  open: null,
  "10s": 10_000,
  "15s": 15_000,
  "30s": 30_000,
  "60s": 60_000,
  press: null,
}

export interface ReadState<T> {
  // Last value read. Kept even after a later failure.
  value: T | null
  // Time value was read (UNIX milliseconds).
  readAt: number | null
  // Reason of the last failure. Empty once read.
  error: string
  // HTTP code of the last failure. Distinguishes missing (404) from unreadable (403 and so on).
  code: number | null
  loading: boolean
  // Whether stopped due to an unretryable failure.
  stopped: boolean
  // Completed and total counts while reading a repetition of known size. null unless read reports
  // them.
  progress: Progress | null
}

interface Held<T> extends ReadState<T> {
  // Which target the value belongs to.
  slot: object | null
  // Time reading finished (including failures). The next re-read is counted from here.
  settledAt: number | null
}

const EMPTY: Held<never> = {
  value: null,
  readAt: null,
  error: "",
  code: null,
  loading: false,
  slot: null,
  settledAt: null,
  stopped: false,
  progress: null,
}

// Ends of the reads that collectReads is gathering.
let collected: Promise<void>[] | null = null

// Resolves once all reads by refresh calls inside run have finished (including failures). Does not
// wait for those not read, such as off-screen ones. Automatic interval re-reads are not included.
export async function collectReads(run: () => void): Promise<void> {
  const reads: Promise<void>[] = []
  collected = reads
  try {
    run()
  } finally {
    collected = null
  }
  await Promise.all(reads)
}

// Tells collectReads when a re-read is requested (join) and when it has finished or decided not to
// read (release).
export function useCollected() {
  const waiting = useRef<(() => void)[]>([])
  return {
    join: useCallback(() => {
      collected?.push(new Promise((done) => waiting.current.push(done)))
    }, []),
    release: useCallback(() => {
      for (const done of waiting.current.splice(0)) done()
    }, []),
  }
}

// Shared hook for reading a section's value. Pass a function that calls readObjects or readObject
// (a function combining two requests is also fine).
// - read is null for kinds it does not apply to and while the section is closed.
// - key is the target's name including the connection ID. When it changes, the value is discarded
//   and the previous target's value is never returned.
// - active is whether the tab and pane are on screen. While false, does not read, and reads what
//   was requested only once when shown.
// - reloads is a count that triggers a re-read when it advances (reconnects and so on). With press,
//   it only releases a stop and does not read.
//
// On an unretryable failure (retryable is false, or refused), stops while showing the reason. The
// stop is released only by refresh, reloads or a key change. Reopening the section or returning to
// the tab does not read. When the section is reopened, open ones read, and interval ones read if
// the interval has passed. Both return the previous value while reading. On returning to the tab,
// only interval ones read, if the interval has passed. every may change midway (10s only during a
// rollout, open once settled, and so on). When changed to an interval one, counts from the last
// time reading finished, and reads right away if already past. The refresh mode
// (RefreshModeContext) applies directly to the interval. While paused, on reopening, does not read
// if there is a value, and reads even interval ones if there is none (press ones and those stopped
// by an unretryable failure are not read).
//
// A read that reads a repetition of known size returns the completed count as progress by passing
// the given onProgress to settleLimited.
export function useRead<T>(
  read:
    | ((onProgress: (progress: Progress) => void) => Promise<ReadOutcome<T>>)
    | null,
  {
    key,
    every,
    active = true,
    reloads = 0,
  }: { key: string; every: ReadEvery; active?: boolean; reloads?: number },
): ReadState<T> & { refresh: () => void } {
  // Mark made per target. Values are held with this mark, and values with a different mark from the
  // current one are not returned (even on returning to the same target, the previous value is not
  // shown).
  const [slot, setSlot] = useState(() => ({ key }))
  if (slot.key !== key) setSlot({ key })
  const [held, setHeld] = useState<Held<T>>(EMPTY)
  const current = held.slot === slot && slot.key === key
  const now = current ? held : EMPTY
  // Number of times refresh was called.
  const [asks, setAsks] = useState(0)
  const { join, release } = useCollected()
  const refresh = useCallback(() => {
    join()
    setAsks((count) => count + 1)
  }, [join])

  const paused = useRefreshMode() === "paused"
  const interval = INTERVALS[every]
  const open = read !== null
  // What has not been read yet. asked was requested by refresh, due is anything else (held without
  // reading during press).
  const wanted = useRef<"" | "due" | "asked">("")
  const seen = useRef<{
    slot: object | null
    asks: number
    reloads: number
    open: boolean
  }>({ slot: null, asks: 0, reloads, open: false })
  // Number of the last request sent, and whether that request is being read.
  const request = useRef(0)
  const reading = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      release()
    }
  }, [release])

  // biome-ignore lint/correctness/useExhaustiveDependencies: read is recreated on every render, so it is checked only when the reason to read (the compared values below) changes
  useEffect(() => {
    const before = seen.current
    seen.current = { slot, asks, reloads, open }
    if (before.slot !== slot) wanted.current = "due"
    if (asks !== before.asks) {
      wanted.current = "asked"
    } else if (
      reloads !== before.reloads ||
      (open &&
        !before.open &&
        !now.loading &&
        !now.stopped &&
        (paused ? every !== "press" && now.value === null : every === "open"))
    ) {
      wanted.current ||= "due"
    }
    if (!active || !read) release()
    if (!active || !read || wanted.current === "") return
    if (wanted.current === "due" && every === "press") return
    wanted.current = ""

    // If requested repeatedly, only the newest is used. Results arriving after key changes have a
    // different mark and are not returned.
    const number = ++request.current
    reading.current = true
    const settle = (change: Partial<Held<T>>) => {
      if (!mounted.current || number !== request.current) return
      reading.current = false
      release()
      const settledAt = Date.now()
      setHeld((before) => ({
        ...before,
        ...change,
        loading: false,
        progress: null,
        settledAt,
      }))
    }
    setHeld({ ...now, slot, loading: true, stopped: false, progress: null })
    const onProgress = (progress: Progress) => {
      if (mounted.current && number === request.current)
        setHeld((before) => ({ ...before, progress }))
    }
    read(onProgress).then(
      (outcome) =>
        settle(
          outcome.kind === "read"
            ? { value: outcome, readAt: outcome.readAt, error: "", code: null }
            : {
                error: outcome.error,
                code: outcome.code,
                stopped: !outcome.retryable,
              },
        ),
      // Failure before sending (no connection, invalid name format). It will not succeed on retry.
      (cause) =>
        settle({
          error: errorMessage(cause),
          code: null,
          stopped: true,
        }),
    )
  }, [slot, asks, reloads, open, active, every])

  // The schedule is made only while the effect below is running, so active is always true (to avoid
  // reading twice when shown). Those without an interval are not scheduled, so the passed value is
  // unused.
  const schedule = useAutoRefresh(
    true,
    () => {
      if (!reading.current) refresh()
    },
    interval ?? undefined,
  )
  const { loading, stopped, settledAt } = now
  const repeats = active && open && interval !== null && !loading && !stopped
  useEffect(() => {
    if (repeats && settledAt !== null) return schedule(settledAt)
  }, [repeats, settledAt, schedule])

  return {
    value: now.value,
    readAt: now.readAt,
    error: now.error,
    code: now.code,
    // Does not show "no value" even in the single render between being shown and sending the first
    // request.
    loading: loading || (active && open && every !== "press" && !current),
    stopped,
    progress: now.progress,
    refresh,
  }
}
