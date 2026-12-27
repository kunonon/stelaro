import type { LogFollow } from "@/adapter/in/hooks/log-follow"
import { stripControlSequences } from "@/domain/log"
import { lineTime } from "@/domain/log-events"
import { sourceKey } from "@/domain/log-sources"
import { foldCase } from "@/domain/search-query"
import type { LogWaitEnd } from "@/domain/waiting"

// If no lines arrive longer than this after opening, lines written earlier will no longer arrive
// (milliseconds)
const BACKLOG_MS = 3_000
// Time from all follows ending until deciding they will not continue (milliseconds). The list of
// replaced Pods is re-read after they end.
export const ENDED_MS = 15_000

// Waits for a line containing the word to arrive on the follow. Looks only at lines written after
// the word was set, and finishes on the first match.
// Lines before the per-pair boundary at the start are ignored even if they arrive again due to a
// reconnect or Retry.
// Case-insensitive, like log search. Calling the returned function stops without calling onEnd.
export function waitForText(
  follow: LogFollow,
  text: string,
  {
    onEnd,
    onStatus,
  }: {
    onEnd: (end: LogWaitEnd) => void
    // Whether it cannot be read now. Call when it may have changed.
    onStatus: (reading: boolean) => void
  },
): () => void {
  const wanted = foldCase(text)
  // The local clock. Used only for pairs with no lines (it can differ from the cluster clock, so it
  // is not used elsewhere).
  const now = lineTime(new Date().toISOString())
  // The boundary per pair. Pairs without one (Pods that appeared after the start) and null treat
  // all arriving lines as new.
  const after = new Map(
    follow
      .sources()
      .map(({ key, newest, openFor }): [string, string | null] => [
        key,
        newest ?? (openFor !== null && openFor >= BACKLOG_MS ? null : now),
      ]),
  )
  let missed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const quit = () => {
    clearTimeout(timer)
    timer = undefined
    follow.tap(null)
  }
  const end = (result: LogWaitEnd) => {
    quit()
    onEnd(result)
  }
  const status = (value: string) => {
    if (value !== "ended") {
      clearTimeout(timer)
      timer = undefined
    } else timer ??= setTimeout(() => end({ kind: "ended", missed }), ENDED_MS)
    onStatus(value === "streaming")
  }
  follow.tap({
    lines: (source, lines) => {
      const boundary = after.get(sourceKey(source)) ?? null
      for (const { time, text: raw } of lines) {
        if (boundary !== null && time !== null && time <= boundary) continue
        const body = stripControlSequences(raw)
        if (!foldCase(body).includes(wanted)) continue
        return end({ kind: "found", line: body, time, pod: source.pod })
      }
    },
    missed: () => {
      missed = true
    },
    status,
    stopped: () => end({ kind: "stopped" }),
  })
  status(follow.current().status)
  return quit
}
