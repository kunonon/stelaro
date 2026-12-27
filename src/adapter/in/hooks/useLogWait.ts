import type { LogFollow } from "@/adapter/in/hooks/log-follow"
import { waitForText } from "@/adapter/in/hooks/log-wait"
import { useWaitPlace, type WaitItem } from "@/adapter/in/hooks/wait-store"
import type { ResourceRef } from "@/domain/resource"
import { logWaitResult } from "@/domain/waiting"

export interface LogWait {
  // A wait in progress or finished. null if none.
  state: WaitItem["state"] | null
  text: string
  // Waiting, but new lines cannot be read at the moment.
  stalled: boolean
  // Reason it cannot wait. null if it can.
  disabled: string | null
  start: (text: string) => void
  // Stops waiting, or clears the result.
  clear: () => void
}

export const isWaiting = (items: readonly WaitItem[], id: number | null) =>
  items.some((item) => item.id === id && item.state.status === "waiting")

const STALLED = "Not reading new lines now. It continues when the logs do."
const quoted = (text: string) => `“${text}”`

// Waits for a word to appear in the logs. It waits on top of follow, so it continues even when
// follow is handed to the lower area. The caller holds the id.
export function useLogWait(
  follow: () => LogFollow | null,
  target: ResourceRef,
  {
    id,
    onChange,
    disabled,
  }: {
    id: number | null
    onChange: (id: number | null) => void
    disabled: string | null
  },
): LogWait {
  const { waits, connection, items } = useWaitPlace()
  const item = items.find((item) => item.id === id)
  const waiting = item?.state.status === "waiting"
  return {
    state: item?.state ?? null,
    text: item?.what.replace(/^Notify on /, "") ?? "",
    stalled: waiting && item.state.text === STALLED,
    disabled: waiting ? "Already waiting for text. Cancel it first." : disabled,
    start: (text) => {
      const followed = follow()
      if (!followed || waiting) return
      if (id !== null) waits.dismiss(id)
      const name = `${target.kind.kind} ${target.name}`
      const place = [target.namespace, connection.name]
        .filter(Boolean)
        .join(" · ")
      let stop = () => {}
      const started = waits.begin({
        connection,
        subject: `Logs of ${name} in ${target.namespace}`,
        what: `Notify on ${quoted(text)}`,
        text: "",
        stop: () => stop(),
      })
      stop = waitForText(followed, text, {
        onEnd: (end) =>
          waits.end(
            started,
            logWaitResult(text, name, place, end),
            end.kind === "found"
              ? { text: end.line, time: end.time }
              : undefined,
          ),
        onStatus: (reading) =>
          waits.progress(started, reading ? "Reading new lines" : STALLED),
      })
      onChange(started)
    },
    clear: () => {
      if (id === null) return
      if (waiting) waits.cancel(id)
      else waits.dismiss(id)
      onChange(null)
    },
  }
}
