import { act, cleanup, fireEvent, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  QUIT_SAVE_TIMEOUT_MS,
  useQuitRequests,
  useTabMenu,
  useTabs,
} from "@/adapter/in/hooks/useTabs"
import type { ClusterConnection } from "@/domain/cluster"
import type { ConnectionTarget } from "@/domain/tabs"
import type { AppCommand, DesktopOs, MenuCommand } from "@/port/desktop-api"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const TARGET: ConnectionTarget = {
  source: { kind: "default" },
  context: "dev",
  fingerprint: null,
  awsProfile: null,
}
const CONNECTION: ClusterConnection = {
  id: "c1",
  context: "prod",
  server: "https://prod.example.com",
}

// Subscriptions for reconnect and authentication markers in tests that do not verify reconnect.
const QUIET = {
  reconnect: async () => ({
    certificate: null,
    version: { gitVersion: "v1.34.0", major: "1", minor: "34" },
  }),
  watchUnauthorized: async () => () => {},
}

// IDs of tabs with something to lose, and IDs of tabs that were asked about.
function closeGuard(lossy: string[] = []) {
  const asked: string[] = []
  return {
    asked,
    guard: {
      hasLoss: (id: string) => lossy.includes(id),
      ask: (id: string) => {
        asked.push(id)
      },
    },
  }
}

it("closes the tab without an unhandled rejection when disconnect fails, keeping context and reason until Dismiss", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  const api = {
    ...QUIET,
    disconnect: () => Promise.reject(new Error("ipc down")),
  }
  const { result } = renderHook(() => useTabs(api, closeGuard().guard))
  const id = result.current.activeId
  act(() => result.current.connectTab(id, CONNECTION, TARGET))

  act(() => result.current.closeTab(id))
  await vi.waitFor(() =>
    expect(result.current.disconnectErrors).toEqual([
      { context: "prod", reason: "ipc down" },
    ]),
  )

  expect(result.current.tabs.some((tab) => tab.id === id)).toBe(false)
  // Does not drop it to console.
  expect(error).not.toHaveBeenCalledWith(
    "Failed to disconnect",
    expect.anything(),
  )
  act(() => result.current.dismissDisconnectErrors())
  expect(result.current.disconnectErrors).toEqual([])
})

it("requestCloseTab disconnects and closes like closeTab if nothing would be lost, else only asks", async () => {
  const disconnected: string[] = []
  const api = {
    ...QUIET,
    disconnect: async (id: string) => {
      disconnected.push(id)
    },
  }
  const lossy = ["lossy"]
  const { asked, guard } = closeGuard(lossy)
  const { result } = renderHook(() => useTabs(api, guard))
  const first = result.current.activeId
  act(() => result.current.connectTab(first, CONNECTION, TARGET))
  act(() => result.current.openTab())
  const second = result.current.activeId
  lossy.push(second)

  act(() => result.current.requestCloseTab(second))
  expect(asked).toEqual([second])
  expect(result.current.tabs).toHaveLength(2)

  act(() => result.current.requestCloseTab(first))
  expect(disconnected).toEqual(["c1"])
  expect(result.current.tabs.map((tab) => tab.id)).toEqual([second])
})

// Renders useTabs and useTabMenu connected. menu.emit counts as selecting a menu item.
function renderTabMenu(os: DesktopOs | null, lossy: string[] = []) {
  const menu = { emit: (_command: MenuCommand) => {} }
  const desktop = {
    watchMenuCommands: async (onCommand: (command: MenuCommand) => void) => {
      menu.emit = onCommand
      return () => {}
    },
  }
  const { asked, guard } = closeGuard(lossy)
  const api = { ...QUIET, disconnect: async () => {} }
  const moves: (1 | -1 | "goTo" | AppCommand)[] = []
  const rendered = renderHook(() => {
    const tabs = useTabs(api, guard)
    useTabMenu(desktop, os, {
      ...tabs,
      move: (by) => moves.push(by),
      goTo: () => moves.push("goTo"),
      runApp: (command) => moves.push(command),
    })
    return tabs
  })
  return { ...rendered, menu, asked, moves }
}

it("the menu's Close Tab also goes through requestCloseTab, asking if something would be lost", async () => {
  const lossy: string[] = []
  const { result, menu, asked } = renderTabMenu("macos", lossy)
  await act(async () => {})
  lossy.push(result.current.activeId)

  act(() => menu.emit("closeTab"))

  expect(asked).toEqual([result.current.activeId])
  expect(result.current.tabs).toHaveLength(1)
})

const press = (
  key: string,
  modifiers: KeyboardEventInit = {},
  target: EventTarget = window,
) => {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

it("on Linux, Ctrl+Shift+T opens, Ctrl+Tab and Ctrl+Shift+Tab switch, Ctrl+Shift+W asks if something would be lost", async () => {
  const lossy: string[] = []
  const { result, asked } = renderTabMenu("linux", lossy)
  const first = result.current.activeId

  const open = press("T", { shiftKey: true })
  expect(open.defaultPrevented).toBe(true)
  expect(result.current.tabs).toHaveLength(2)
  const second = result.current.activeId

  press("Tab")
  expect(result.current.activeId).toBe(first)
  press("Tab", { shiftKey: true })
  expect(result.current.activeId).toBe(second)

  lossy.push(second)
  press("W", { shiftKey: true })
  expect(asked).toEqual([second])
  expect(result.current.tabs).toHaveLength(2)
  lossy.length = 0
  press("W", { shiftKey: true })
  expect(result.current.tabs.map((tab) => tab.id)).toEqual([first])
})

it("takes Linux keys first even inside the terminal element, not passing them to the shell, except Ctrl+T and Alt combinations", () => {
  const { result } = renderTabMenu("windows")
  const terminal = document.createElement("div")
  document.body.append(terminal)
  // The terminal (xterm) receives keys on its own element and stops them.
  const reached = vi.fn((event: Event) => event.stopPropagation())
  terminal.addEventListener("keydown", reached)

  const tab = press("Tab", {}, terminal)
  expect(tab.defaultPrevented).toBe(true)
  expect(reached).not.toHaveBeenCalled()

  press("t", {}, terminal)
  press("T", { shiftKey: true, altKey: true }, terminal)
  expect(reached).toHaveBeenCalledTimes(2)
  expect(result.current.tabs).toHaveLength(1)
  terminal.remove()
})

it("Move Tab Left and Move Tab Right in the menu move the selected tab, but not past the ends", () => {
  const { result, menu } = renderTabMenu("macos")
  act(() => result.current.openTab())
  const [first, second] = result.current.tabs.map((tab) => tab.id)

  act(() => menu.emit("moveTabLeft"))
  expect(result.current.tabs.map((tab) => tab.id)).toEqual([second, first])
  expect(result.current.activeId).toBe(second)
  act(() => menu.emit("moveTabLeft"))
  expect(result.current.tabs.map((tab) => tab.id)).toEqual([second, first])
  act(() => menu.emit("moveTabRight"))
  expect(result.current.tabs.map((tab) => tab.id)).toEqual([first, second])
})

it("on Linux and Windows, Ctrl+Shift+PageUp and PageDown move the selected tab, not without Shift or with Alt or Meta", () => {
  const { result } = renderTabMenu("linux")
  act(() => result.current.openTab())
  const [first, second] = result.current.tabs.map((tab) => tab.id)
  const order = () => result.current.tabs.map((tab) => tab.id)

  for (const modifiers of [
    {},
    { shiftKey: true, altKey: true },
    { shiftKey: true, metaKey: true },
  ]) {
    expect(press("PageUp", modifiers).defaultPrevented).toBe(false)
    expect(order()).toEqual([first, second])
  }
  const left = press("PageUp", { shiftKey: true })
  expect(left.defaultPrevented).toBe(true)
  expect(order()).toEqual([second, first])
  press("PageDown", { shiftKey: true })
  expect(order()).toEqual([first, second])
})

it("takes no keys on macOS or before the OS is read (on macOS the menu takes them)", () => {
  for (const os of ["macos", null] as const) {
    const { result, unmount } = renderTabMenu(os)
    const event = press("T", { shiftKey: true })
    expect(event.defaultPrevented).toBe(false)
    expect(result.current.tabs).toHaveLength(1)
    unmount()
  }
})

it("a close request finishes at once if nothing would be lost, else asks, then finishes via the returned function", async () => {
  let request = () => {}
  const finishQuit = vi.fn(async () => {})
  const desktop = {
    watchQuitRequests: async (onRequest: () => void) => {
      request = onRequest
      return () => {}
    },
    finishQuit,
  }
  const guard = { lossy: false, asked: 0 }
  const { result } = renderHook(() =>
    useQuitRequests(desktop, {
      hasLoss: () => guard.lossy,
      ask: () => {
        guard.asked += 1
      },
      beforeQuit: async () => {},
    }),
  )
  await act(async () => {})

  act(() => request())
  await vi.waitFor(() => expect(finishQuit).toHaveBeenCalledTimes(1))

  guard.lossy = true
  act(() => request())
  expect(guard.asked).toBe(1)
  expect(finishQuit).toHaveBeenCalledTimes(1)
  act(() => result.current())
  await vi.waitFor(() => expect(finishQuit).toHaveBeenCalledTimes(2))
})

// Renders the hook that receives close requests, with beforeQuit replaced.
function renderQuit(beforeQuit: () => Promise<void>) {
  let request = () => {}
  const finishQuit = vi.fn(async () => {})
  const desktop = {
    watchQuitRequests: async (onRequest: () => void) => {
      request = onRequest
      return () => {}
    },
    finishQuit,
  }
  const rendered = renderHook(() =>
    useQuitRequests(desktop, {
      hasLoss: () => false,
      ask: () => {},
      beforeQuit,
    }),
  )
  return { ...rendered, request: () => request(), finishQuit }
}

it("waits for beforeQuit (saving window and tabs) before calling finishQuit", async () => {
  let saved = () => {}
  const { request, finishQuit } = renderQuit(
    () => new Promise<void>((resolve) => (saved = resolve)),
  )
  await act(async () => {})

  act(() => request())
  await act(async () => {})
  expect(finishQuit).not.toHaveBeenCalled()
  await act(async () => saved())
  expect(finishQuit).toHaveBeenCalledTimes(1)
})

it("finishes after QUIT_SAVE_TIMEOUT_MS even if beforeQuit never returns or fails", async () => {
  vi.useFakeTimers()
  try {
    const hung = renderQuit(() => new Promise<void>(() => {}))
    await act(async () => {})
    act(() => hung.request())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUIT_SAVE_TIMEOUT_MS - 1)
    })
    expect(hung.finishQuit).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(hung.finishQuit).toHaveBeenCalledTimes(1)
    hung.unmount()

    const failed = renderQuit(() => Promise.reject(new Error("disk full")))
    await act(async () => {})
    act(() => failed.request())
    await act(async () => {})
    expect(failed.finishQuit).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})

it("takes Back, Forward and Go To by key on Linux and Windows, and by menu on macOS", async () => {
  const press = (init: KeyboardEventInit, target: Element = document.body) =>
    fireEvent.keyDown(target, init)
  const { moves, menu } = renderTabMenu("linux")
  await act(async () => {})
  press({ key: "ArrowLeft", altKey: true })
  press({ key: "ArrowRight", altKey: true })
  press({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true })
  expect(moves).toEqual([-1, 1, "goTo"])
  act(() => menu.emit("back"))
  expect(moves).toEqual([-1, 1, "goTo", -1])
})

it.each(["monaco-editor", "xterm"])(
  "inside %s, takes neither Back/Forward keys nor the menu, passing them through, but takes Go To",
  async (name) => {
    const host = document.createElement("div")
    host.className = name
    const input = host.appendChild(document.createElement("textarea"))
    document.body.append(host)
    const { moves, menu } = renderTabMenu("linux")
    await act(async () => {})
    // true if not canceled.
    expect(fireEvent.keyDown(input, { key: "ArrowLeft", altKey: true })).toBe(
      true,
    )
    expect(fireEvent.keyDown(input, { key: "ArrowRight", altKey: true })).toBe(
      true,
    )
    input.focus()
    act(() => menu.emit("back"))
    act(() => menu.emit("forward"))
    expect(moves).toEqual([])
    fireEvent.keyDown(input, {
      key: "P",
      code: "KeyP",
      ctrlKey: true,
      shiftKey: true,
    })
    act(() => menu.emit("goTo"))
    expect(moves).toEqual(["goTo", "goTo"])
    host.remove()
  },
)
