import {
  TERMINAL_SILENCE_SECONDS,
  type TerminalWaitEnd,
} from "@/domain/waiting"

const CHECK_MS = 1_000

// Waits for the first of a terminal bell, 30 seconds without output and exit.
// What happens while viewing the terminal (viewed) is not notified, and the 30 seconds of silence
// are counted from when viewing stops.
export function createTerminalWait(
  viewed: () => boolean,
  onEnd: (end: TerminalWaitEnd) => void,
) {
  let quietSince = Date.now()
  let over = false
  const stop = () => {
    over = true
    clearInterval(timer)
  }
  const end = (result: TerminalWaitEnd) => {
    if (over) return
    stop()
    onEnd(result)
  }
  // Timers lag in hidden windows, so decide by time difference, not count
  const timer = setInterval(() => {
    if (viewed()) quietSince = Date.now()
    else if (Date.now() - quietSince >= TERMINAL_SILENCE_SECONDS * 1_000)
      end({ kind: "silent" })
  }, CHECK_MS)
  return {
    output: () => {
      quietSince = Date.now()
    },
    bell: () => {
      if (!viewed()) end({ kind: "bell" })
    },
    // The terminal ended. If it ended while being viewed, do not notify and return false.
    closed: (error: string): boolean => {
      if (viewed()) return false
      end({ kind: "closed", error })
      return true
    },
    stop,
  }
}

export type TerminalWait = ReturnType<typeof createTerminalWait>
