import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { SavedWindow, Settings } from "@/domain/settings"
import {
  type SavedTab,
  savedTabs,
  type TabsState,
  tabsReducer,
} from "@/domain/tabs"
import type { DesktopApi } from "@/port/desktop-api"

// Time to wait from a change until saving. Does not write repeatedly while the window is being
// moved, making one operation one write.
export const SESSION_SAVE_DELAY_MS = 1000

// What is restored on the next launch.
type Session = Pick<Settings, "window" | "tabs" | "activeTab">

// Queue that runs startup auto-connects one at a time in order. run returns a Promise that ends
// when the connection attempt ends (success, failure, cancellation, closing the tab).
export interface AutoConnect {
  enqueue(run: () => Promise<void>): void
}

const sameSession = (a: Session, b: Session) =>
  JSON.stringify(a) === JSON.stringify(b)

// Restores window position and size and the open tabs from the previous launch, and saves to the
// settings file when they change.
// - Once the success of loading settings is decided (even if unreadable), restores the window only
//   once. Returns in windowRestored whether the window has been restored (App shows the window
//   after restoring).
// - Once settings can be read, restores tabs only once. Also restores there when first unreadable
//   and read by Retry (so that the tabs in the read file are not overwritten by the empty tab from
//   while it was unreadable).
// - Makes the values right after restoring tabs the "last saved values", not writing on launch
//   alone. Does not save before that.
// - On change, waits SESSION_SAVE_DELAY_MS and writes in one batch. flush writes without waiting
//   and returns its completion (used before quitting).
// - Runs the restored tabs' auto-connects one at a time through the autoConnect queue. Does not
//   start until settings finish loading and the setting that hides the console window reaches the
//   implementation side (consoleApplied), so that users on Windows with the setting to hide windows
//   do not see the plugin's window.
export function useSession(
  desktop: Pick<DesktopApi, "restoreWindow" | "watchWindowPlacement">,
  settings: {
    settings: Settings
    settled: boolean
    // Whether the settings file could be read (false while running on defaults because it could
    // not).
    loaded: boolean
    setSession: (session: Session) => Promise<void>
  },
  tabs: {
    state: TabsState
    restoreTabs: (tabs: SavedTab[], activeTab: number) => void
  },
  consoleApplied: boolean,
) {
  const [windowRestored, setWindowRestored] = useState(false)
  // Holds the latest values, since they are used from timers and subscriptions. Written before the
  // effects below, so that effects of the same render read the new values.
  const latest = useRef({ settings, tabs })
  useEffect(() => {
    latest.current = { settings, tabs }
  })

  const windowAsked = useRef(false)
  const tabsRestored = useRef(false)
  // Last saved values. null until tabs are restored, and meanwhile nothing is saved.
  const saved = useRef<Session | null>(null)
  // Last received window position and size.
  const placement = useRef<SavedWindow | null>(null)
  // Last selected cluster tab. Used for the saved position while the Global Settings tab is
  // selected.
  const lastActive = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const current = (): Session => ({
    window: placement.current,
    ...savedTabs(latest.current.tabs.state, lastActive.current),
  })

  // Stops the timer and saves if different from the last saved values.
  const save = (): Promise<void> => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (saved.current === null) return Promise.resolve()
    const next = current()
    if (sameSession(next, saved.current)) return Promise.resolve()
    saved.current = next
    return latest.current.settings.setSession(next)
  }

  // Resets the timer if there is a difference. Stops the timer if it has returned to the original.
  const schedule = () => {
    if (saved.current === null) return
    clearTimeout(timer.current)
    timer.current = sameSession(current(), saved.current)
      ? undefined
      : setTimeout(() => void save(), SESSION_SAVE_DELAY_MS)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only once when success or failure is decided, using the values at that time
  useEffect(() => {
    if (!settings.settled || windowAsked.current) return
    windowAsked.current = true
    // null if unreadable (keeps the current window). Even on failure, shows the window at its
    // current position and size.
    desktop
      .restoreWindow(settings.settings.window)
      .catch((cause) => console.error("Failed to restore the window", cause))
      .finally(() => setWindowRestored(true))
  }, [settings.settled])

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only once when readable, using the values at that time
  useEffect(() => {
    if (!settings.loaded || tabsRestored.current) return
    tabsRestored.current = true
    const { window: savedWindow, tabs: list, activeTab } = settings.settings
    // Builds the comparison baseline from the state after restoring. When not restored (the user
    // opened a tab first), the state at that time is the baseline.
    const next = tabsReducer(tabs.state, {
      type: "restore",
      tabs: list,
      activeTab,
    })
    // If the window value has not arrived yet, regards the saved value as the current one (same,
    // since it was restored).
    if (placement.current === null) placement.current = savedWindow
    saved.current = { window: savedWindow, ...savedTabs(next, null) }
    tabs.restoreTabs(list, activeTab)
    schedule()
  }, [settings.loaded])

  // biome-ignore lint/correctness/useExhaustiveDependencies: compares only when tab order or selection changes
  useEffect(() => {
    const { tabs: list, activeId } = tabs.state
    if (list.find((tab) => tab.id === activeId)?.kind === "cluster") {
      lastActive.current = activeId
    }
    schedule()
  }, [tabs.state])

  // biome-ignore lint/correctness/useExhaustiveDependencies: subscribes only once per port
  useEffect(() => {
    // Values arriving after stopping (such as StrictMode re-creation) are discarded.
    let stopped = false
    const stop = desktop.watchWindowPlacement((value) => {
      if (stopped) return
      placement.current = value
      schedule()
    })
    stop.catch((cause) =>
      console.error("Failed to watch the window placement", cause),
    )
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [desktop])

  useEffect(() => () => clearTimeout(timer.current), [])

  // Auto-connect queue.
  const ready = settings.settled && consoleApplied
  const readyNow = useRef(ready)
  const queue = useRef<(() => Promise<void>)[]>([])
  const running = useRef(false)
  const pump = useCallback(() => {
    if (running.current || !readyNow.current) return
    const run = queue.current.shift()
    if (!run) return
    running.current = true
    run()
      .catch(() => {})
      .finally(() => {
        running.current = false
        pump()
      })
  }, [])
  useEffect(() => {
    readyNow.current = ready
    pump()
  }, [ready, pump])
  const enqueue = useCallback(
    (run: () => Promise<void>) => {
      queue.current.push(run)
      pump()
    },
    [pump],
  )
  const autoConnect = useMemo<AutoConnect>(() => ({ enqueue }), [enqueue])

  return { windowRestored, autoConnect, flush: save }
}
