import { useEffect, useRef, useState } from "react"

export interface Measured<T> {
  // Whether measuring or stopping. Empty if neither.
  busy: "" | "running" | "stopping"
  // The last finished result. Kept while the next is measured.
  value: T | null
}

const NONE: Measured<never> = { busy: "", value: null }

// Measurement done only when clicked. Runs one per key and holds one result. When slot (the
// target's name) changes or it leaves the UI, cancels what is running and discards the results.
export function useMeasure<T>(slot: string) {
  const [held, setHeld] = useState<{
    slot: string
    entries: Record<string, Measured<T>>
  }>({ slot, entries: {} })
  if (held.slot !== slot) setHeld({ slot, entries: {} })
  const running = useRef(new Map<string, AbortController>())
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancels when the target changes, the same as on leaving
  useEffect(() => {
    const controllers = running.current
    return () => {
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
    }
  }, [slot])

  const put = (key: string, change: Partial<Measured<T>>) =>
    setHeld((now) =>
      now.slot === slot
        ? {
            slot,
            entries: {
              ...now.entries,
              [key]: { ...(now.entries[key] ?? NONE), ...change },
            },
          }
        : now,
    )
  return {
    of: (key: string): Measured<T> =>
      (held.slot === slot && held.entries[key]) || NONE,
    // go returns failures as values too.
    start: (key: string, go: (signal: AbortSignal) => Promise<T>) => {
      if (running.current.has(key)) return
      const controller = new AbortController()
      running.current.set(key, controller)
      put(key, { busy: "running" })
      void go(controller.signal).then((value) => {
        // Results of what was canceled and removed from the table are not mixed into a later
        // target.
        if (running.current.get(key) !== controller) return
        running.current.delete(key)
        put(key, { busy: "", value })
      })
    },
    // Waits for the result until it is confirmed that it stopped inside the container.
    cancel: (key: string) => {
      const controller = running.current.get(key)
      if (!controller) return
      controller.abort()
      put(key, { busy: "stopping" })
    },
  }
}
