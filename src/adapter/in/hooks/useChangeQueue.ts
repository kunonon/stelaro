import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import {
  PROGRESS_FAST_FOR_MS,
  PROGRESS_FAST_MS,
  PROGRESS_LIMIT_MS,
  PROGRESS_SLOW_MS,
  useProgress,
} from "@/adapter/in/hooks/useProgress"
import {
  type ChangeTarget,
  type Follow,
  type HeldChange,
  notSentLine,
  outcomeLine,
  type QueuedChange,
  type ResultLine,
} from "@/domain/change"

export interface QueueOptions {
  stopOnFailure: boolean
  // A name identifying the started process. The starter uses it to check whether results are its
  // own.
  id?: string
  // What is being done (Delete 12 Pods)
  label?: string
  // The text of the state left if it ends without sending the rest. Added to the questions on
  // making Read-only and closing the tab.
  leaves?: string
}

export interface QueueItem {
  target: ChangeTarget
  // following means a sent change is being followed. unchecked means it was sent but following was
  // stopped midway.
  // notSent means not sent because stopped, gone means it was already gone before deletion. A line
  // on waiting is why it cannot be sent yet.
  state:
    | "waiting"
    | "sending"
    | "following"
    | "done"
    | "gone"
    | "unchecked"
    | "failed"
    | "notSent"
  line: ResultLine | null
  // Whether it was (or is being) followed. The UI keeps the result text even after completion.
  followed?: boolean
}

// The running process. Stopping sets stopped so the next one is not sent. wake ends a delayed wait.
interface Run {
  stopped: boolean
  wake: () => void
}

const halt = (run: Run) => {
  run.stopped = true
  run.wake()
}

// Why the next process cannot start while the previous one runs
const BUSY =
  "Other changes are still in progress. Wait for them, or stop them at the top of this tab."
// When sent but never read yet. Does not say it is done.
const SENT: ResultLine = {
  tone: "progress",
  text: "Sent. Checking the progress…",
}
const STOPPED_FOLLOWING: ResultLine = {
  tone: "note",
  text: "The change was sent. Its progress was not checked to the end.",
}

// Same text as check_uid in Rust's change.rs
const UNKNOWN_UID =
  "the UID of this resource is not known, so nothing was sent; wait for it to load, or refresh, and try again"

// Sequential changes (bulk restart, delete, drain and so on). Sends one at a time after the
// previous result, holding results per target.
// Called from a tab component, not the detail pane. It continues after closing the pane or moving
// to another resource, and results stay in the tab.
// When the tab closes, the rest is not sent.
//
// Rules for stopping:
// - A target announced as not sent (has skip) counts as "not sent" with the reason.
// - A target that cannot be sent (no uid, has problem), a rejected change and a change whose
//   completion could not be confirmed are that one item's failure.
//   Only with stopOnFailure does it stop without sending the rest.
// - If send ends with an exception (disconnected, out of scope), the rest is assumed unsendable for
//   the same reason and it always stops.
//   The caller attaches problem to out-of-scope targets beforehand.
// - When switched to readOnly (also on expiry), it always stops. Even if made Writable before the
//   one being sent finishes, the rest is not sent.
//   The question already said "the rest is not sent", so it does not wait for the next one to be
//   rejected.
// - Targets not yet sendable (hold, heldBy) are checked repeatedly at intervals after the others
//   are sent. Interval and cutoff are the same as useProgress.
//   The 10 minutes are counted over the whole process and reset when something is sent or the state
//   of what is waited on changes (targets merely waiting their turn are not cut off).
// - If stopped by stop or Read-only while following, it ends at once without waiting for the
//   result. That item remains as sent.
//   While following the last one there is nothing more to send, so the next process can start (the
//   previous results vanish).
export function useChangeQueue(readOnly: boolean) {
  const [items, setItems] = useState<QueueItem[]>([])
  const run = useRef<Run | null>(null)
  const [about, setAbout] = useState<
    Pick<QueueOptions, "id" | "label" | "leaves">
  >({})
  // The one being followed. Passing a result row to settle advances the process.
  const [watch, setWatch] = useState<{
    at: number
    last: boolean
    follow: Follow
    settle: (line: ResultLine) => void
  } | null>(null)
  const watching = useRef(watch)
  const { line: progress, stopped: unchanged } = useProgress(
    watch?.follow.read ?? null,
    (value) => (watch as NonNullable<typeof watch>).follow.judge(value),
    watch,
  )
  useEffect(() => {
    // Even for a failure that might heal by waiting, such as expiry, end there so the rest is not
    // sent
    if (progress && (progress.tone !== "progress" || unchanged))
      watching.current?.settle(progress)
  }, [progress, unchanged])
  const endWatch = useCallback(() => {
    watching.current = null
    setWatch(null)
  }, [])
  useEffect(
    () => () => {
      if (run.current) halt(run.current)
    },
    [],
  )

  const skipWaiting = useCallback(
    () =>
      setItems((current) =>
        current.map((item) =>
          item.state === "waiting" ? { ...item, state: "notSent" } : item,
        ),
      ),
    [],
  )
  // Does not send the rest. Waits for the result of the one sent but not for its follow.
  const stop = useCallback(() => {
    if (!run.current) return
    halt(run.current)
    skipWaiting()
    const followed = watching.current
    if (!followed) return
    endWatch()
    run.current = null
    setItems((all) =>
      all.map((item, at) =>
        at === followed.at
          ? { ...item, state: "unchecked", line: STOPPED_FOLLOWING }
          : item,
      ),
    )
  }, [skipWaiting, endWatch])
  // The one being sent can finish before a re-render, so stop in a layout effect
  useLayoutEffect(() => {
    if (readOnly) stop()
  }, [readOnly, stop])

  // Starts. While the previous one runs, does nothing and returns false.
  const start = (
    changes: QueuedChange[],
    { stopOnFailure, id, label, leaves }: QueueOptions,
  ): boolean => {
    if (run.current && !watching.current?.last) return false
    endWatch()
    const current: Run = { stopped: false, wake: () => {} }
    run.current = current
    setAbout({ id, label, leaves })
    setItems(
      changes.map(({ target, follow }) => ({
        target,
        state: "waiting",
        line: null,
        ...(follow && { followed: true }),
      })),
    )
    const update = (
      at: number,
      state: QueueItem["state"],
      line: ResultLine | null,
    ) =>
      setItems((all) =>
        all.map((item, index) =>
          index === at ? { ...item, state, line } : item,
        ),
      )
    // Checks and sends one. If it cannot be sent yet, returns why.
    const sendOne = async (
      at: number,
      change: QueuedChange,
      // Whether there is no other unsent target
      last: boolean,
    ): Promise<HeldChange | null> => {
      if (change.skip !== undefined) {
        update(at, "notSent", { tone: "note", text: change.skip })
        return null
      }
      const problem =
        change.problem ??
        (change.target.uid.trim() === "" ? UNKNOWN_UID : undefined)
      let line: ResultLine
      let stops = false
      let gone = false
      if (problem !== undefined) {
        line = notSentLine(problem)
      } else {
        try {
          const held = change.hold ? await change.hold() : null
          // If stopped while checking, do not send
          if (held || current.stopped) return held
          update(at, "sending", null)
          const outcome = await change.send()
          const refused = change.heldBy?.(outcome) ?? null
          if (refused) return refused
          // Only a 404 on a delete request yields a done result without object
          gone = outcome.kind === "done" && outcome.object === null
          line = outcomeLine(
            outcome,
            typeof change.done === "string"
              ? change.done
              : change.done(outcome.kind === "done" ? outcome.object : null),
          )
          stops = change.stopsOn?.(outcome) ?? false
          const { follow } = change
          // If stopped or the tab closed while sending, following does not start either
          if (line.tone === "done" && follow && current.stopped) {
            line = STOPPED_FOLLOWING
          } else if (line.tone === "done" && follow) {
            update(at, "following", SENT)
            const end = await new Promise<ResultLine>((settle) => {
              watching.current = { at, last, follow, settle }
              setWatch(watching.current)
            })
            endWatch()
            // Unless the follow result is done, we cannot say it is OK to move on
            line = end.tone === "done" ? end : { ...end, tone: "failed" }
          }
        } catch (cause) {
          line = notSentLine(cause)
          stops = true
        }
      }
      const failed = line.tone === "failed"
      update(
        at,
        failed
          ? "failed"
          : line === STOPPED_FOLLOWING
            ? "unchecked"
            : gone
              ? "gone"
              : "done",
        line,
      )
      if (failed && (stops || stopOnFailure)) current.stopped = true
      return null
    }
    const send = async () => {
      const started = Date.now()
      let changedAt = started
      let seen = ""
      let pending = [...changes.entries()]
      while (pending.length > 0) {
        const held: { at: number; change: QueuedChange; why: HeldChange }[] = []
        for (const [index, [at, change]] of pending.entries()) {
          if (current.stopped) break
          const why = await sendOne(
            at,
            change,
            index === pending.length - 1 && held.length === 0,
          )
          if (!why) continue
          held.push({ at, change, why })
          update(at, current.stopped ? "notSent" : "waiting", {
            tone: "note",
            text: why.text,
          })
        }
        if (current.stopped || held.length === 0) break
        const now = Date.now()
        const last = JSON.stringify(
          held.map(({ at, why }) => [at, why.seen ?? why.text]),
        )
        if (last !== seen) {
          seen = last
          changedAt = now
        }
        if (now - changedAt >= PROGRESS_LIMIT_MS) {
          for (const { at, why } of held)
            update(at, "failed", {
              tone: "failed",
              text: "No change for 10 minutes. Stopped trying",
              detail: why.text,
            })
          break
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            resolve,
            now - started < PROGRESS_FAST_FOR_MS
              ? PROGRESS_FAST_MS
              : PROGRESS_SLOW_MS,
          )
          current.wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        pending = held.map(({ at, change }) => [at, change])
      }
      run.current = null
      skipWaiting()
    }
    void send()
    return true
  }

  // The row of the one being followed changes on every read
  const shown = watch
    ? items.map((item, at) =>
        at === watch.at ? { ...item, line: progress ?? item.line } : item,
      )
    : items
  const waiting = items.filter(({ state }) => state === "waiting").length
  return {
    items: shown,
    // Number not finished (including the one being sent or followed). 0 means not running.
    remaining: items.filter(({ state }) =>
      ["waiting", "sending", "following"].includes(state),
    ).length,
    // Why a new process cannot start. null if it can. start returns false meanwhile.
    busy: items.some(({ state }) => state === "waiting" || state === "sending")
      ? BUSY
      : null,
    // Number not yet sent. Shown in the questions on making Read-only and closing the tab.
    waiting,
    // The started process's name and the text of the state left if stopped now. Empty once all are
    // sent.
    id: about.id,
    // What is being done. Empty if nothing.
    label: about.label ?? "",
    leaves: waiting > 0 ? (about.leaves ?? "") : "",
    start,
    stop,
    // Clears the results. Does nothing while running.
    clear: () => {
      if (!run.current) setItems([])
    },
  }
}

export type ChangeQueue = ReturnType<typeof useChangeQueue>
