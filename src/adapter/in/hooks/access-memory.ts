import type { ReadOutcome } from "@/port/cluster-api"

// How long answers are reused. Permissions change during a connection, so buttons are not kept
// disabled by answers older than this.
const FRESH_MS = 60_000

// Memory of answers about your own permissions. A cluster tab holds one, so that opening other
// resources in succession does not ask the same thing again.
// The reconnect count goes into the key, and the detail pane's Refresh discards everything.
export interface AccessMemory {
  recall: <T>(
    key: string,
    go: () => Promise<ReadOutcome<T>>,
  ) => Promise<ReadOutcome<T>>
  clear: () => void
}

export function accessMemory(): AccessMemory {
  const held = new Map<string, { at: number; answer: Promise<unknown> }>()
  return {
    recall: <T>(key: string, go: () => Promise<ReadOutcome<T>>) => {
      const known = held.get(key)
      if (known && Date.now() - known.at < FRESH_MS)
        return known.answer as Promise<ReadOutcome<T>>
      const entry = { at: Date.now(), answer: go() }
      held.set(key, entry)
      // Failures to read are not remembered
      const forget = () => {
        if (held.get(key) === entry) held.delete(key)
      }
      entry.answer.then((outcome) => {
        if (outcome.kind === "refused") forget()
      }, forget)
      return entry.answer
    },
    clear: () => held.clear(),
  }
}
