import { act, cleanup, renderHook } from "@testing-library/react"
import { useReducer } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  SESSION_SAVE_DELAY_MS,
  useSession,
} from "@/adapter/in/hooks/useSession"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import {
  type ConnectionTarget,
  initialTabs,
  type SavedTab,
  type TabsAction,
  tabsReducer,
} from "@/domain/tabs"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const DEV: ConnectionTarget = {
  source: { kind: "default" },
  context: "dev",
  fingerprint: "fp-dev",
  awsProfile: null,
}
// Tab that does not remember search or view.
const savedTab = (target: ConnectionTarget | null): SavedTab => ({
  target,
  search: null,
  view: "list",
})
const WINDOW = { x: 10, y: 20, width: 1280, height: 800, maximized: false }

type Session = Pick<Settings, "window" | "tabs" | "activeTab">

// Holds settings and tab state and renders useSession. Saved values remain in sessions.
function renderSession(
  initial: {
    settled?: boolean
    loaded?: boolean
    settings?: Settings
    consoleApplied?: boolean
    setSession?: (session: Session) => Promise<void>
  } = {},
) {
  const fake = fakeDesktopApi()
  const sessions: Session[] = []
  const props = {
    settled: initial.settled ?? true,
    loaded: initial.loaded ?? initial.settled ?? true,
    settings: initial.settings ?? DEFAULT_SETTINGS,
    consoleApplied: initial.consoleApplied ?? true,
  }
  const setSession =
    initial.setSession ??
    (async (session: Session) => {
      sessions.push(session)
    })
  const rendered = renderHook(
    ({ settled, loaded, settings, consoleApplied }) => {
      const [state, dispatch] = useReducer(tabsReducer, undefined, initialTabs)
      const session = useSession(
        fake.desktop,
        { settings, settled, loaded, setSession },
        {
          state,
          restoreTabs: (tabs, activeTab) =>
            dispatch({ type: "restore", tabs, activeTab }),
        },
        consoleApplied,
      )
      return { session, state, dispatch }
    },
    { initialProps: props },
  )
  const dispatch = (action: TabsAction) =>
    act(() => rendered.result.current.dispatch(action))
  return { ...rendered, ...fake, sessions, props, dispatch }
}

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })

it("restores window and tabs only once after settings finish loading, then becomes windowRestored", async () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    window: WINDOW,
    tabs: [savedTab(DEV), savedTab(null)],
    activeTab: 1,
  }
  const view = renderSession({ settled: false, settings })
  await flush()
  expect(view.restoredWindows).toEqual([])
  expect(view.result.current.session.windowRestored).toBe(false)

  view.rerender({ ...view.props, settled: true, loaded: true })
  await flush()
  expect(view.restoredWindows).toEqual([WINDOW])
  expect(view.result.current.session.windowRestored).toBe(true)
  expect(view.result.current.state.tabs.map((tab) => tab.id)).toEqual([
    "tab-2",
    "tab-3",
  ])
  expect(view.result.current.state.activeId).toBe("tab-3")

  // Even on re-render, does not restore again.
  view.rerender({ ...view.props, settled: true, loaded: true })
  await flush()
  expect(view.restoredWindows).toEqual([WINDOW])
})

it("calls restoreWindow(null) to show the window even when settings cannot be read, and saves nothing meanwhile", async () => {
  const view = renderSession({ loaded: false })
  await flush()
  expect(view.restoredWindows).toEqual([null])
  expect(view.result.current.session.windowRestored).toBe(true)
  view.dispatch({ type: "open" })
  act(() => view.windowPlacement.emit(WINDOW))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2)
  })
  expect(view.sessions).toEqual([])
})

it("restores tabs when Retry reads after a first failure, without overwriting the file's tabs with empty ones", async () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    tabs: [savedTab(DEV)],
  }
  // Defaults while it could not be read.
  const view = renderSession({ loaded: false })
  await flush()
  expect(view.restoredWindows).toEqual([null])

  view.rerender({ ...view.props, settings, loaded: true })
  await flush()
  expect(view.result.current.state.tabs).toEqual([
    {
      kind: "cluster",
      id: "tab-2",
      connection: null,
      target: DEV,
      search: null,
      view: "list",
    },
  ])
  // The window is no longer applied (not moved after being shown).
  expect(view.restoredWindows).toEqual([null])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2)
  })
  expect(view.sessions).toEqual([])
})

it("does not save on launch alone", async () => {
  const view = renderSession({
    settings: { ...DEFAULT_SETTINGS, tabs: [savedTab(DEV)], window: WINDOW },
  })
  await flush()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3)
  })
  expect(view.sessions).toEqual([])

  // On the first launch too (no saved tabs), does not write because of a difference from the one
  // empty tab that was opened.
  const first = renderSession()
  await flush()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3)
  })
  expect(first.sessions).toEqual([])
})

it("does not save on launch alone for tabs remembering search and view, or with an unusable load source", async () => {
  const tabs: SavedTab[] = [
    { target: DEV, search: "status=Error", view: "map" },
    {
      target: {
        source: { kind: "wsl", distribution: "Ubuntu", path: null, seal: null },
        context: "dev",
        fingerprint: "fp",
        awsProfile: "prod",
      },
      search: "",
      view: "list",
    },
  ]
  const view = renderSession({ settings: { ...DEFAULT_SETTINGS, tabs } })
  await flush()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3)
  })
  expect(view.sessions).toEqual([])

  // When writing for other changes too, remembered values are not dropped.
  view.dispatch({ type: "open" })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS)
  })
  expect(view.sessions).toEqual([
    { window: null, tabs: [...tabs, savedTab(null)], activeTab: 2 },
  ])
})

it("saves only once, after waiting from the last arrival, even if the window value arrives twice", async () => {
  const view = renderSession()
  await flush()
  act(() => view.windowPlacement.emit({ ...WINDOW, x: 1 }))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS - 1)
  })
  act(() => view.windowPlacement.emit(WINDOW))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS - 1)
  })
  expect(view.sessions).toEqual([])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(view.sessions).toEqual([
    { window: WINDOW, tabs: [savedTab(null)], activeTab: 0 },
  ])
})

it("does not save when a tab is opened and closed back to the original", async () => {
  const view = renderSession()
  await flush()
  view.dispatch({ type: "open" })
  view.dispatch({ type: "close", id: "tab-2" })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2)
  })
  expect(view.sessions).toEqual([])
})

it("flush saves without waiting for the timer and waits for that save, writing nothing without a difference", async () => {
  let finish = () => {}
  const sessions: Session[] = []
  const view = renderSession({
    setSession: (session) => {
      sessions.push(session)
      return new Promise((resolve) => (finish = resolve))
    },
  })
  await flush()
  view.dispatch({ type: "open" })

  let done = false
  act(() => {
    void view.result.current.session.flush().then(() => {
      done = true
    })
  })
  expect(sessions).toEqual([
    { window: null, tabs: [savedTab(null), savedTab(null)], activeTab: 1 },
  ])
  await flush()
  expect(done).toBe(false)
  await act(async () => finish())
  expect(done).toBe(true)

  // After saving, does not rewrite even when the timer fires. A flush with no difference also ends
  // right away.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2)
  })
  await act(() => view.result.current.session.flush())
  expect(sessions).toHaveLength(1)
})

it("does not start auto-connect until ready, and runs them one at a time in order", async () => {
  const view = renderSession({ consoleApplied: false })
  await flush()
  const started: string[] = []
  const finishes: (() => void)[] = []
  const run = (name: string) => () =>
    new Promise<void>((resolve) => {
      started.push(name)
      finishes.push(resolve)
    })
  act(() => {
    view.result.current.session.autoConnect.enqueue(run("first"))
    view.result.current.session.autoConnect.enqueue(run("second"))
  })
  await flush()
  expect(started).toEqual([])

  view.rerender({ ...view.props, consoleApplied: true })
  await flush()
  expect(started).toEqual(["first"])

  await act(async () => finishes[0]())
  expect(started).toEqual(["first", "second"])
})

it("a failed attempt also advances the queue", async () => {
  const view = renderSession()
  await flush()
  const started: string[] = []
  act(() => {
    view.result.current.session.autoConnect.enqueue(async () => {
      started.push("first")
      throw new Error("exec failed")
    })
    view.result.current.session.autoConnect.enqueue(async () => {
      started.push("second")
    })
  })
  await flush()
  expect(started).toEqual(["first", "second"])
})
