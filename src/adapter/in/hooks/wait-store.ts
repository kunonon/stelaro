import { createContext, use, useEffect, useSyncExternalStore } from "react"
import type { WaitResult } from "@/domain/waiting"
import type { DesktopApi } from "@/port/desktop-api"

// The connection that started the wait. name is kept as it was at start, because it stays in the
// list after the tab is closed.
export interface WaitConnection {
  id: string
  name: string
}

export interface WaitItem {
  id: number
  connection: WaitConnection
  // What is being waited on ("Deployment web in shop").
  subject: string
  // What is being waited for ("Notify when done").
  what: string
  state: // text is the in-between status. null means not started yet (waiting for the request's response).
    | { status: "waiting"; text: string | null }
    | {
        status: "ended"
        tone: WaitResult["tone"]
        text: string
        // The time it finished (milliseconds).
        at: number
        // The matched log line. Shown only inside the app.
        line?: { text: string; time: string | null }
      }
  // The count shown on the tab heading. Reset to 0 when that tab is viewed.
  unseen: number
}

type Begin = Pick<WaitItem, "connection" | "subject" | "what"> & {
  // Called only once on cancellation.
  stop: () => void
  text: string | null
}

// The waiting operations of the whole app and their results. It outlives the screen or tab that
// started it, so one is placed outside React.
// Only this issues OS notifications. Whether they appeared is unknown, so the same result is always
// left in the list.
export function createWaitStore(desktop: Pick<DesktopApi, "notify">) {
  let items: readonly WaitItem[] = []
  const stops = new Map<number, () => void>()
  const listeners = new Set<() => void>()
  let nextId = 1
  const set = (next: readonly WaitItem[]) => {
    items = next
    for (const listener of listeners) listener()
  }
  const change = (id: number, state: WaitItem["state"], unseen = 0) =>
    set(
      items.map((item) => (item.id === id ? { ...item, state, unseen } : item)),
    )
  const waiting = (id: number) =>
    items.find((item) => item.id === id && item.state.status === "waiting")
  const remove = (id: number) => set(items.filter((item) => item.id !== id))
  const tell = ({ notice }: Pick<WaitResult, "notice">) => {
    // Even if it cannot be shown, the result appears in the list and on the tab heading.
    if (notice) desktop.notify(notice.title, notice.body).catch(() => {})
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    items: () => items,
    begin: ({ stop, text, ...item }: Begin): number => {
      const id = nextId++
      stops.set(id, stop)
      set([
        ...items,
        { ...item, id, state: { status: "waiting", text }, unseen: 0 },
      ])
      return id
    },
    // The in-between status changed.
    progress: (id: number, text: string) => {
      const item = waiting(id)
      if (item && item.state.text !== text)
        change(id, { status: "waiting", text })
    },
    // Finished. It announces only once, and does nothing after cancellation or from the second time
    // on.
    end: (
      id: number,
      result: WaitResult,
      line?: { text: string; time: string | null },
    ) => {
      if (!waiting(id)) return
      stops.delete(id)
      const { tone, text } = result
      change(
        id,
        { status: "ended", tone, text, at: Date.now(), ...(line && { line }) },
        result.notice ? 1 : 0,
      )
      tell(result)
    },
    // Lists things found without waiting as finished. count is the number to add to the tab
    // heading.
    post: (
      item: Pick<WaitItem, "connection" | "subject" | "what">,
      result: WaitResult,
      count: number,
    ) => {
      const { tone, text } = result
      set([
        ...items,
        {
          ...item,
          id: nextId++,
          state: { status: "ended", tone, text, at: Date.now() },
          unseen: count,
        },
      ])
      tell(result)
    },
    // Stops waiting and removes it from the list.
    cancel: (id: number) => {
      const stop = stops.get(id)
      stops.delete(id)
      if (waiting(id)) remove(id)
      stop?.()
    },
    // Removes a finished result from the list.
    dismiss: (id: number) => {
      if (!waiting(id)) remove(id)
    },
    // The tab of that connection was viewed.
    see: (connectionId: string) => {
      const isUnseen = (item: WaitItem) =>
        item.unseen > 0 && item.connection.id === connectionId
      if (items.some(isUnseen))
        set(
          items.map((item) => (isUnseen(item) ? { ...item, unseen: 0 } : item)),
        )
    },
  }
}

export type WaitStore = ReturnType<typeof createWaitStore>

// What hooks inside a cluster tab use to start a wait.
export interface WaitPlace {
  waits: WaitStore
  connection: WaitConnection
}
export const WaitPlaceContext = createContext<WaitPlace>({
  waits: createWaitStore({ notify: async () => {} }),
  connection: { id: "", name: "" },
})

// The place in the current tab where a wait is started, and the list of waits for the whole app.
export function useWaitPlace() {
  const place = use(WaitPlaceContext)
  return { ...place, items: useWaitItems(place.waits) }
}

export const useWaitItems = (waits: WaitStore) =>
  useSyncExternalStore(waits.subscribe, waits.items)

// The number of unseen results per connection. For the selected tab (activeId) while the window is
// in front, treat them as seen and set 0.
export function useUnseen(
  waits: WaitStore,
  activeId: string | null,
): ReadonlyMap<string, number> {
  const items = useWaitItems(waits)
  useEffect(() => {
    if (activeId === null) return
    const see = () => {
      if (document.hasFocus()) waits.see(activeId)
    }
    see()
    const unsubscribe = waits.subscribe(see)
    window.addEventListener("focus", see)
    return () => {
      unsubscribe()
      window.removeEventListener("focus", see)
    }
  }, [waits, activeId])
  const counts = new Map<string, number>()
  for (const { connection, unseen } of items)
    if (unseen > 0)
      counts.set(connection.id, (counts.get(connection.id) ?? 0) + unseen)
  return counts
}
