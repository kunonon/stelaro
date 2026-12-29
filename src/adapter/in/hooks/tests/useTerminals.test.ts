import { act, cleanup, renderHook } from "@testing-library/react"
import { StrictMode, useEffect, useRef } from "react"
import { afterEach, expect, it } from "vitest"
import { useTerminals } from "@/adapter/in/hooks/useTerminals"
import type { TerminalWiring } from "@/adapter/in/ui/terminal-screen"
import { POD_KIND } from "@/domain/resource"
import type { TerminalEnd } from "@/domain/temporary-pod"
import type { TerminalEvent, TerminalTarget } from "@/port/cluster-api"

afterEach(cleanup)

const TARGET = {
  namespace: "shop",
  pod: "web",
  container: "app",
  mode: { kind: "shell" as const },
}

// A fake port that, for each open, keeps the arguments passed, the channel for sending notices, the
// input sent, and the number of closes. It does not finish opening until resolve or reject is
// called.
function fakeTerminals() {
  const sessions: {
    connectionId: string
    target: TerminalTarget
    emit: (event: TerminalEvent) => void
    sent: string[]
    resized: [number, number][]
    closed: number
    resolve: () => void
    reject: (cause: unknown) => void
  }[] = []
  const api = {
    openTerminal: (
      connectionId: string,
      target: TerminalTarget,
      onEvent: (event: TerminalEvent) => void,
    ) =>
      new Promise<{
        send: (data: string) => void
        resize: (cols: number, rows: number) => void
        close: () => void
      }>((resolve, reject) => {
        const session = {
          connectionId,
          target,
          emit: onEvent,
          sent: [] as string[],
          resized: [] as [number, number][],
          closed: 0,
          reject,
          resolve: () =>
            resolve({
              send: (data) => {
                session.sent.push(data)
              },
              resize: (cols, rows) => {
                session.resized.push([cols, rows])
              },
              close: () => {
                session.closed += 1
              },
            }),
        }
        sessions.push(session)
      }),
  }
  return { api, sessions }
}

// A fake port that does nothing, passed to tests that do not use the clipboard or the browser.
const DESKTOP = {
  readClipboardText: async () => "",
  writeClipboardText: async () => {},
}

type Opened = Omit<TerminalTarget, "cols" | "rows">

// Use it as the terminal of one pane (p1). Treat it as shown on screen, and keep the written output
// in written.
function usePane(
  api: Parameters<typeof useTerminals>[0],
  desktop: Parameters<typeof useTerminals>[1],
  shown: string | null = "p1",
  written: (Uint8Array | string)[] = [],
) {
  const terminals = useTerminals(api, desktop, "c1", shown)
  const pane = terminals.inPane("p1")
  const wiring = useRef<TerminalWiring | null>(null)
  const { screen } = pane
  useEffect(
    () =>
      screen.mount(
        document.body,
        () => ({}),
        (_, given) => {
          wiring.current = given
          return {
            write: (data) => written.push(data),
            reset: () => {},
            focus: () => {},
            size: () => ({ cols: 80, rows: 24 }),
            setColorScheme: () => {},
            dispose: () => {},
          }
        },
      ),
    [screen, written],
  )
  return {
    ...pane,
    live: terminals.live,
    open: (target: Opened, onEnd?: (by: TerminalEnd) => void) =>
      terminals.open("p1", target, onEnd),
    // Characters typed on screen, and the changed size.
    send: (data: string) => wiring.current?.onData(data),
    resize: (cols: number, rows: number) =>
      wiring.current?.onResize(cols, rows),
  }
}

const CONNECTED: TerminalEvent = {
  kind: "connected",
  container: "app",
  input: true,
  stdinOnce: false,
}

it("closes a terminal closed before it finished opening once opening finishes", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))

  act(() => void result.current.open(TARGET))
  expect(result.current.status).toBe("connecting")
  act(() => result.current.close())
  await act(async () => sessions[0].resolve())

  expect(sessions[0].closed).toBe(1)
  expect(result.current.status).toBe("ended")
})

it("discards late output and notices from the previous terminal after reopening", async () => {
  const { api, sessions } = fakeTerminals()
  const written: Uint8Array[] = []
  const { result } = renderHook(() => usePane(api, DESKTOP, "p1", written))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  act(() => void result.current.open({ ...TARGET, mode: { kind: "attach" } }))
  await act(async () => sessions[1].resolve())
  // The previous terminal is closed.
  expect(sessions[0].closed).toBe(1)

  act(() => {
    sessions[0].emit({ kind: "output", data: new Uint8Array([111, 108, 100]) })
    sessions[0].emit({ kind: "end", error: "old" })
    sessions[1].emit({
      kind: "connected",
      container: "app",
      input: false,
      stdinOnce: false,
    })
    sessions[1].emit({ kind: "output", data: new Uint8Array([110, 101, 119]) })
  })
  expect(written.map((data) => new TextDecoder().decode(data))).toEqual(["new"])
  expect(result.current).toMatchObject({
    status: "open",
    mode: { kind: "attach" },
    input: false,
    error: "",
  })
})

it("holds the connected container and whether closing also closes stdin once connected", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open({ ...TARGET, mode: { kind: "attach" } }))
  // While connecting, it holds the selected container.
  expect(result.current.connectedContainer).toBe("app")
  await act(async () => sessions[0].resolve())

  act(() =>
    sessions[0].emit({
      kind: "connected",
      container: "repl",
      input: true,
      stdinOnce: true,
    }),
  )
  expect(result.current).toMatchObject({
    status: "open",
    connectedContainer: "repl",
    input: true,
    stdinOnce: true,
  })
})

it("closes an open terminal when it leaves the screen", async () => {
  const { api, sessions } = fakeTerminals()
  const { result, unmount } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  unmount()
  expect(sessions[0].closed).toBe(1)
})

it("closes a terminal that ended before it finished opening, and keeps it ended", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))

  act(() => sessions[0].emit({ kind: "end", error: "gone" }))
  await act(async () => sessions[0].resolve())

  expect(sessions[0].closed).toBe(1)
  expect(result.current).toMatchObject({ status: "ended", error: "gone" })
})

it("closes only once when it ends after connecting, and a later unmount adds no more closes", async () => {
  const { api, sessions } = fakeTerminals()
  const { result, unmount } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  act(() => sessions[0].emit(CONNECTED))

  act(() => sessions[0].emit({ kind: "end", error: "exit 1" }))
  expect(sessions[0].closed).toBe(1)
  expect(result.current).toMatchObject({
    status: "ended",
    error: "exit 1",
    message: "",
  })
  unmount()
  expect(sessions[0].closed).toBe(1)
})

it("ends with an empty error when it ends without an error", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())

  act(() => sessions[0].emit({ kind: "end", error: null }))
  expect(result.current).toMatchObject({ status: "ended", error: "" })
})

it("becomes ended and holds the reason when opening fails", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  expect(result.current.status).toBe("connecting")

  await act(async () => sessions[0].reject(new Error("read-only mode")))
  expect(result.current).toMatchObject({
    status: "ended",
    message: "",
    error: "Error: read-only mode",
  })
})

it("does not rewrite the state when opening fails after close", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  act(() => result.current.close())

  await act(async () => sessions[0].reject(new Error("late")))
  expect(result.current).toMatchObject({ status: "ended", error: "" })
})

it("clears the previous reason when the user closes it", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  act(() => sessions[0].emit({ kind: "end", error: "exit 1" }))
  expect(result.current.error).toBe("exit 1")

  act(() => result.current.close())
  expect(result.current).toMatchObject({ status: "ended", error: "" })
})

it("passes the connection ID and target to the port, and clears the progress message once connected", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  expect([sessions[0].connectionId, sessions[0].target]).toEqual([
    "c1",
    { ...TARGET, cols: 80, rows: 24 },
  ])

  act(() => sessions[0].emit({ kind: "status", message: "Pulling image" }))
  expect(result.current.message).toBe("Pulling image")
  act(() => sessions[0].emit(CONNECTED))
  expect(result.current).toMatchObject({ status: "open", message: "" })
})

it("passes input to the port only after connecting, discards input while connecting, and passes size changes", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())

  // Even after opening finishes, do not buffer until it is connected.
  act(() => result.current.send("rm -rf x\r"))
  expect(sessions[0].sent).toEqual([])

  act(() => sessions[0].emit(CONNECTED))
  act(() => result.current.send("ls\r"))
  act(() => result.current.resize(100, 30))
  expect(sessions[0].sent).toEqual(["ls\r"])
  expect(sessions[0].resized).toEqual([[100, 30]])
})

it("remembers size changes made before opening finishes and passes only the last one once after opening", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => usePane(api, DESKTOP))
  // The size before opening is passed at open time, so it is not sent.
  act(() => result.current.resize(70, 20))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())
  expect(sessions[0].resized).toEqual([])

  act(() => void result.current.open(TARGET))
  act(() => result.current.resize(90, 25))
  act(() => result.current.resize(100, 30))
  await act(async () => sessions[1].resolve())
  expect(sessions[1].resized).toEqual([[100, 30]])
})

it("writes terminal output as the received bytes without copying them", async () => {
  const { api, sessions } = fakeTerminals()
  const written: Uint8Array[] = []
  const { result } = renderHook(() => usePane(api, DESKTOP, "p1", written))
  act(() => void result.current.open(TARGET))
  await act(async () => sessions[0].resolve())

  const data = new Uint8Array([104, 105])
  act(() => sessions[0].emit({ kind: "output", data }))
  expect(written).toHaveLength(1)
  expect(written[0]).toBe(data)
})

it("reads and writes the clipboard through the port and puts failures into notice", async () => {
  const { api } = fakeTerminals()
  const written: string[] = []
  const working = {
    ...DESKTOP,
    readClipboardText: async () => "pasted",
    writeClipboardText: async (text: string) => {
      written.push(text)
    },
  }
  const { result, rerender } = renderHook(
    ({ desktop }) => usePane(api, desktop),
    { initialProps: { desktop: working } },
  )

  await act(() => result.current.copy("selected"))
  expect(written).toEqual(["selected"])
  let pasted: string | null = null
  await act(async () => {
    pasted = await result.current.paste()
  })
  expect(pasted).toBe("pasted")
  expect(result.current.notice).toBe("")

  rerender({
    desktop: {
      ...DESKTOP,
      readClipboardText: () => Promise.reject(new Error("no display")),
      writeClipboardText: () => Promise.reject(new Error("no display")),
    },
  })
  await act(() => result.current.copy("selected"))
  expect(result.current.notice).toBe(
    "Could not copy to the clipboard: no display",
  )
  await act(async () => {
    pasted = await result.current.paste()
  })
  expect(pasted).toBeNull()
  expect(result.current.notice).toBe("Could not read the clipboard: no display")
})

it("writes output that arrived before it was shown when it is shown", async () => {
  const { api, sessions } = fakeTerminals()
  const { result } = renderHook(() => useTerminals(api, DESKTOP, "c1", "p1"))
  act(() => void result.current.open("p1", TARGET))
  await act(async () => sessions[0].resolve())
  act(() =>
    sessions[0].emit({ kind: "output", data: new Uint8Array([104, 105]) }),
  )
  const written: unknown[] = []
  result.current.inPane("p1").screen.mount(
    document.body,
    () => ({}),
    () => ({
      write: (data) => written.push(data),
      reset: () => {},
      focus: () => {},
      size: () => ({ cols: 80, rows: 24 }),
      setColorScheme: () => {},
      dispose: () => {},
    }),
  )
  expect(written).toEqual([new Uint8Array([104, 105])])
})

it("announces how it ended only once, and StrictMode does not treat it as closed right after connecting", async () => {
  const ways: [string, (pane: ReturnType<typeof usePane>) => void, string][] = [
    ["closes", (pane) => pane.close(), "user"],
    ["reopens", (pane) => void pane.open(TARGET), "user"],
  ]
  for (const [, leave, by] of ways) {
    const { api, sessions } = fakeTerminals()
    const ends: string[] = []
    const { result, unmount } = renderHook(() => usePane(api, DESKTOP), {
      wrapper: StrictMode,
    })
    act(() => void result.current.open(TARGET, (end) => ends.push(end)))
    await act(async () => sessions[0].resolve())
    act(() => sessions[0].emit(CONNECTED))
    expect(sessions).toHaveLength(1)
    expect(sessions[0].closed).toBe(0)
    expect(ends).toEqual([])
    expect(result.current.live).toMatchObject([
      { namespace: "shop", pod: "web" },
    ])

    act(() => leave(result.current))
    act(() => sessions[0].emit({ kind: "end", error: null, exited: true }))
    expect(ends).toEqual([by])
    unmount()
    expect(ends).toEqual([by])
  }
  for (const [event, by] of [
    [{ kind: "end", error: "exit code 1", exited: true }, "exited"],
    [{ kind: "end", error: "read-only mode was turned on" }, "failed"],
  ] as [TerminalEvent, string][]) {
    const { api, sessions } = fakeTerminals()
    const ends: string[] = []
    const { result } = renderHook(() => usePane(api, DESKTOP))
    act(() => void result.current.open(TARGET, (end) => ends.push(end)))
    await act(async () => sessions[0].resolve())
    act(() => sessions[0].emit(event))
    act(() => result.current.close())
    expect(ends).toEqual([by])
  }
})

it("closes as closed by the user when the drawn pane changes, and announces nothing when only the tab unmounts", async () => {
  const { api, sessions } = fakeTerminals()
  const ends: string[] = []
  const { result, rerender, unmount } = renderHook(
    ({ shown }) => useTerminals(api, DESKTOP, "c1", shown),
    { initialProps: { shown: "p1" as string | null } },
  )
  act(() => void result.current.open("p1", TARGET, (by) => ends.push(by)))
  await act(async () => sessions[0].resolve())
  // The terminal of a pane to be shown next can be opened before it is shown.
  act(() => {
    void result.current.open("p2", TARGET, (by) => ends.push(`p2 ${by}`))
    rerender({ shown: "p2" })
  })
  await act(async () => sessions[1].resolve())
  expect(ends).toEqual(["user"])
  expect(sessions.map(({ closed }) => closed)).toEqual([1, 0])
  expect(result.current.live).toHaveLength(1)
  unmount()
  expect(sessions[1].closed).toBe(1)
  expect(ends).toEqual(["user"])
})

const WEB = { kind: POD_KIND, namespace: "shop", name: "web" }

it("keeps a terminal moved to the bottom area without reconnecting across pane changes, and ends it once on close", async () => {
  const { api, sessions } = fakeTerminals()
  const written: string[] = []
  const ends: TerminalEnd[] = []
  const { result, rerender, unmount } = renderHook(
    ({ shown }: { shown: string | null }) =>
      useTerminals(api, DESKTOP, "c1", shown),
    {
      initialProps: { shown: "p1" as string | null },
      wrapper: StrictMode,
    },
  )
  const { screen } = result.current.inPane("p1")
  let wiring: TerminalWiring | null = null
  const renderer = {
    write: (data: Uint8Array | string) => written.push(String(data)),
    reset: () => {},
    focus: () => {},
    size: () => ({ cols: 80, rows: 24 }),
    setColorScheme: () => {},
    dispose: () => {},
  }
  let made = 0
  const open = (_: HTMLElement, given: TerminalWiring) => {
    made += 1
    wiring = given
    return renderer
  }
  const inPane = { onLeave: () => {} }
  const unmountPane = screen.mount(document.body, () => inPane, open)
  await act(async () => {
    void result.current.open("p1", TARGET, (by) => ends.push(by))
  })
  await act(async () => sessions[0].resolve())
  act(() => sessions[0].emit(CONNECTED))

  act(() => void result.current.toDock("p1", WEB))
  expect(sessions).toHaveLength(1)
  expect(result.current.inPane("p1").status).toBe("idle")
  expect(result.current.docked).toMatchObject([
    { origin: WEB, status: "open", pod: "web", container: "app" },
  ])
  // Even if it is placed at the next location and then removed from the previous one, the one at
  // the next location remains.
  const dock = { onLeave: () => {} }
  screen.mount(document.body, () => dock, open)
  unmountPane()
  expect(made).toBe(1)
  expect(wiring).not.toBeNull()
  const wired = wiring as unknown as TerminalWiring
  expect(wired.place()).toBe(dock)

  rerender({ shown: null })
  expect(sessions[0].closed).toBe(0)
  expect(result.current.live).toHaveLength(1)
  act(() => sessions[0].emit({ kind: "output", data: "after" as never }))
  expect(written).toEqual(["after"])
  act(() => wired.onData("ls"))
  act(() => wired.onResize(100, 10))
  expect(sessions[0].sent).toEqual(["ls"])
  expect(sessions[0].resized).toEqual([[100, 10]])

  // It cannot be removed while connected.
  act(() => result.current.docked[0].remove())
  expect(result.current.docked).toHaveLength(1)
  act(() => result.current.docked[0].close())
  expect(sessions[0].closed).toBe(1)
  expect(ends).toEqual(["user"])
  expect(result.current.live).toEqual([])
  expect(result.current.docked[0].status).toBe("ended")
  act(() => result.current.docked[0].remove())
  expect(result.current.docked).toEqual([])
  unmount()
  expect(ends).toEqual(["user"])
})

it("closes the terminals in the bottom area when the tab unmounts", async () => {
  const { api, sessions } = fakeTerminals()
  const { result, unmount } = renderHook(() =>
    useTerminals(api, DESKTOP, "c1", "p1"),
  )
  result.current.inPane("p1")
  await act(async () => void result.current.open("p1", TARGET))
  await act(async () => sessions[0].resolve())
  act(() => void result.current.toDock("p1", WEB))
  unmount()
  expect(sessions[0].closed).toBe(1)
})
