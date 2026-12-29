import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode, StrictMode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  collectReads,
  type ReadEvery,
  useRead,
} from "@/adapter/in/hooks/useRead"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import type { ReadOutcome } from "@/port/cluster-api"

type Outcome = ReadOutcome<{ object: unknown }>

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(document, "hidden")
})

// Advances 1 second at a time. Within a single act, re-renders are batched to the end, so finishing
// a read and scheduling the next would not progress.
const advance = async (ms: number) => {
  for (let rest = ms; rest > 0; rest -= 1_000)
    await act(() => vi.advanceTimersByTimeAsync(Math.min(rest, 1_000)))
  await act(() => vi.advanceTimersByTimeAsync(0))
}

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  })
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"))
  })
}

const refused = (
  code: number | null,
  retryable: boolean,
  error = "no",
): Outcome => ({ kind: "refused", code, error, retryable })

interface Props {
  key?: string
  every: ReadEvery
  active?: boolean
  reloads?: number
  open?: boolean
}

// Returns the head of answers on each read (if none, puts which read it is into object and counts
// it as read). When hold is set, does not return until release is called.
function setup(
  initial: Props,
  options: { mode?: RefreshMode; strict?: boolean } = {},
) {
  const source = {
    calls: [] as string[],
    answers: [] as (Outcome | Error)[],
    hold: false,
    release: [] as (() => void)[],
  }
  let mode = options.mode ?? "auto"
  const wrapper = ({ children }: { children: ReactNode }) => {
    const inner = createElement(
      RefreshModeContext.Provider,
      { value: mode },
      children,
    )
    return options.strict ? createElement(StrictMode, null, inner) : inner
  }
  let props = { key: "a", open: true, ...initial }
  const hook = renderHook(
    ({ key, open, ...rest }: Props & { key: string }) => {
      const read = async (): Promise<Outcome> => {
        source.calls.push(key)
        const count = source.calls.length
        const answer = source.answers.shift()
        if (source.hold)
          await new Promise<void>((resolve) => source.release.push(resolve))
        if (answer instanceof Error) throw answer.message
        return (
          answer ?? {
            kind: "read",
            readAt: Date.now(),
            object: `${key}${count}`,
          }
        )
      }
      return useRead(open ? read : null, { key, ...rest })
    },
    { initialProps: props, wrapper },
  )
  return {
    source,
    get now() {
      return hook.result.current
    },
    get object() {
      return hook.result.current.value?.object
    },
    set: async (change: Partial<Props>) => {
      props = { ...props, ...change }
      hook.rerender(props)
      await advance(0)
    },
    setMode: async (next: RefreshMode) => {
      mode = next
      hook.rerender(props)
      await advance(0)
    },
    refresh: async () => {
      act(() => hook.result.current.refresh())
      await advance(0)
    },
    unmount: hook.unmount,
  }
}

it("open reads only once when shown, and does not read even after the interval or on returning to the tab", async () => {
  const view = setup({ every: "open" })
  // Loading even in the render before the request is sent.
  expect(view.now).toMatchObject({ value: null, loading: true })
  await advance(0)
  expect(view.object).toBe("a1")
  expect(view.now).toMatchObject({ loading: false, error: "", code: null })
  expect(view.now.readAt).toBe(Date.now())

  await advance(600_000)
  await view.set({ active: false })
  await view.set({ active: true })
  expect(view.source.calls).toHaveLength(1)
})

it("open reads while showing the previous value when the section is reopened", async () => {
  const view = setup({ every: "open" })
  await advance(0)
  await view.set({ open: false })
  expect(view.object).toBe("a1")

  view.source.hold = true
  await view.set({ open: true })
  expect(view.object).toBe("a1")
  expect(view.now.loading).toBe(true)
  // Closing and opening mid-read does not read twice.
  await view.set({ open: false })
  await view.set({ open: true })
  expect(view.source.calls).toHaveLength(2)
  view.source.release[0]()
  await advance(0)
  expect(view.object).toBe("a2")
})

it("those with an interval read every interval after finishing, and not while hidden", async () => {
  const view = setup({ every: "10s" })
  await advance(9_000)
  expect(view.source.calls).toHaveLength(1)
  await advance(1_000)
  expect(view.object).toBe("a2")

  // When returning before the interval has passed, waits for the remainder.
  await view.set({ active: false })
  await advance(4_000)
  await view.set({ active: true })
  expect(view.source.calls).toHaveLength(2)
  await advance(6_000)
  expect(view.source.calls).toHaveLength(3)

  // When returning after it has passed, reads just once right away.
  await view.set({ active: false })
  await advance(60_000)
  expect(view.source.calls).toHaveLength(3)
  await view.set({ active: true })
  expect(view.source.calls).toHaveLength(4)
  await advance(10_000)
  expect(view.source.calls).toHaveLength(5)
})

it("does not read while the window is hidden, and reads once when it becomes visible", async () => {
  const view = setup({ every: "10s" })
  await advance(0)
  setHidden(true)
  await advance(60_000)
  expect(view.source.calls).toHaveLength(1)
  setHidden(false)
  await advance(0)
  expect(view.source.calls).toHaveLength(2)
  await advance(10_000)
  expect(view.source.calls).toHaveLength(3)
})

it("gets the next re-read even when the section is closed and reopened mid-interval", async () => {
  const view = setup({ every: "10s" })
  await advance(4_000)
  await view.set({ open: false })
  await advance(2_000)
  await view.set({ open: true })
  expect(view.source.calls).toHaveLength(1)
  await advance(4_000)
  expect(view.source.calls).toHaveLength(2)
  await advance(10_000)
  expect(view.source.calls).toHaveLength(3)

  // If the interval passed while closed, reads when opened.
  await view.set({ open: false })
  await advance(30_000)
  expect(view.source.calls).toHaveLength(3)
  await view.set({ open: true })
  expect(view.source.calls).toHaveLength(4)
})

it("keeps reading counted from the last read when changed from open to 10s, and stops when changed back to open", async () => {
  const view = setup({ every: "open" })
  await advance(4_000)
  await view.set({ every: "10s" })
  expect(view.source.calls).toHaveLength(1)
  await advance(6_000)
  expect(view.source.calls).toHaveLength(2)
  await advance(10_000)
  expect(view.source.calls).toHaveLength(3)

  await view.set({ every: "open" })
  await advance(60_000)
  expect(view.source.calls).toHaveLength(3)

  // If the interval has passed, reads right away on change.
  await view.set({ every: "10s" })
  expect(view.source.calls).toHaveLength(4)
  await advance(10_000)
  expect(view.source.calls).toHaveLength(5)
})

it("press reads only when refresh is called", async () => {
  const view = setup({ every: "press" })
  expect(view.now.loading).toBe(false)
  await advance(60_000)
  await view.set({ reloads: 1 })
  await view.set({ open: false })
  await view.set({ open: true })
  expect(view.source.calls).toHaveLength(0)

  await view.refresh()
  expect(view.object).toBe("a1")
  await advance(60_000)
  expect(view.source.calls).toHaveLength(1)

  // When the target changes, discards the value and does not read.
  await view.set({ key: "b" })
  expect(view.now).toMatchObject({ value: null, readAt: null, loading: false })
  expect(view.source.calls).toHaveLength(1)
})

it("does not stay loading, nor show the arriving result, when the target changes during a press read", async () => {
  const view = setup({ every: "press" })
  view.source.hold = true
  await view.refresh()
  expect(view.now.loading).toBe(true)
  await view.set({ key: "b" })
  expect(view.now.loading).toBe(false)
  view.source.release[0]()
  await advance(0)
  expect(view.now).toMatchObject({ value: null, loading: false })
  // Returning to the original target does not show the discarded value.
  await view.set({ key: "a" })
  expect(view.now.value).toBeNull()
})

it("returns no previous value from the first render after the target changes, and does not use late results", async () => {
  const seen: [string, unknown][] = []
  const release: Record<string, (outcome: Outcome) => void> = {}
  const { rerender, result } = renderHook(
    ({ target }) => {
      const state = useRead<{ object: unknown }>(
        () =>
          new Promise((resolve) => {
            release[target] = resolve
          }),
        { key: target, every: "open" },
      )
      seen.push([target, state.value?.object])
      return state
    },
    { initialProps: { target: "a" } },
  )
  await act(async () => release.a({ kind: "read", readAt: 1, object: "A" }))
  expect(result.current.value?.object).toBe("A")
  rerender({ target: "b" })
  rerender({ target: "c" })
  // The previous target's result arrives after the new target has been read first.
  await act(async () => release.c({ kind: "read", readAt: 3, object: "C" }))
  await act(async () => release.b({ kind: "read", readAt: 2, object: "B" }))

  expect(result.current.value?.object).toBe("C")
  expect(seen.filter(([, object]) => object !== undefined)).toEqual(
    seen
      .filter(([, object]) => object !== undefined)
      .map(([target]) => [target, target.toUpperCase()]),
  )
})

it("reads only once when shown for a first display, target change, reloads or refresh while hidden", async () => {
  const view = setup({ every: "open", active: false })
  await view.set({ key: "b" })
  await view.set({ reloads: 1 })
  await view.refresh()
  expect(view.source.calls).toEqual([])
  expect(view.now.loading).toBe(false)

  await view.set({ active: true })
  expect(view.source.calls).toEqual(["b"])

  for (const ask of [() => view.set({ reloads: 2 }), view.refresh]) {
    const before = view.source.calls.length
    await view.set({ active: false })
    await ask()
    expect(view.source.calls).toHaveLength(before)
    await view.set({ active: true })
    expect(view.source.calls).toHaveLength(before + 1)
  }
})

it("receives the result even when hidden mid-read", async () => {
  const view = setup({ every: "open" })
  view.source.hold = true
  await view.refresh()
  await view.set({ active: false })
  for (const release of view.source.release) release()
  await advance(0)
  expect(view.object).toBe("a2")
  expect(view.now.loading).toBe(false)
})

it("keeps the previous value and reason on a retryable failure, and reads again at the next interval", async () => {
  const view = setup({ every: "10s" })
  await advance(0)
  const readAt = view.now.readAt
  view.source.answers = [refused(500, true, "etcd is busy")]
  await advance(10_000)
  expect(view.now).toMatchObject({
    readAt,
    error: "etcd is busy",
    code: 500,
    loading: false,
  })
  expect(view.object).toBe("a1")

  await advance(10_000)
  expect(view.now).toMatchObject({ error: "", code: null })
  expect(view.object).toBe("a3")
})

it("does not read on unretryable failures, on interval, reopen or tab return, and keeps the reason", async () => {
  for (const every of ["10s", "open"] as const) {
    const view = setup({ every })
    await advance(0)
    view.source.answers = [refused(403, false, "forbidden")]
    await view.refresh()
    expect(view.source.calls).toHaveLength(2)

    await advance(60_000)
    await view.set({ open: false })
    await view.set({ open: true })
    await view.set({ active: false })
    await view.set({ active: true })
    await view.set({ every: "30s" })
    await advance(60_000)
    expect(view.source.calls).toHaveLength(2)
    expect(view.now).toMatchObject({ error: "forbidden", code: 403 })
    expect(view.object).toBe("a1")
    view.unmount()
  }
})

it("releases the stop with refresh, reloads or a target change", async () => {
  const view = setup({ every: "10s" })
  const steps = [
    () => view.refresh(),
    () => view.set({ reloads: 1 }),
    () => view.set({ key: "b" }),
  ]
  for (const step of steps) {
    view.source.answers = [refused(404, false)]
    await view.refresh()
    const before = view.source.calls.length
    await advance(20_000)
    expect(view.source.calls).toHaveLength(before)
    await step()
    expect(view.source.calls).toHaveLength(before + 1)
    expect(view.now.error).toBe("")
    await advance(10_000)
    expect(view.source.calls).toHaveLength(before + 2)
  }
})

it("also stops when refused (failure before sending)", async () => {
  const view = setup({ every: "10s" })
  view.source.answers = [new Error("not connected")]
  await view.refresh()
  expect(view.now).toMatchObject({ error: "not connected", code: null })
  const before = view.source.calls.length
  await advance(60_000)
  expect(view.source.calls).toHaveLength(before)
})

it("uses only the newer result when refresh is called mid-read", async () => {
  const view = setup({ every: "open" })
  await advance(0)
  view.source.hold = true
  await view.refresh()
  await view.refresh()
  view.source.release[1]()
  await advance(0)
  expect(view.object).toBe("a3")
  view.source.release[0]()
  await advance(0)
  expect(view.object).toBe("a3")
})

it("reads only once even under StrictMode, and not after unmounting", async () => {
  const view = setup({ every: "10s" }, { strict: true })
  await advance(0)
  expect(view.source.calls).toHaveLength(1)
  expect(view.object).toBe("a1")
  await advance(10_000)
  expect(view.source.calls).toHaveLength(2)
  view.unmount()
  await advance(60_000)
  expect(view.source.calls).toHaveLength(2)
})

it("in 60s mode, counts the interval, and the decisions on reopen and tab return, in 60 seconds", async () => {
  const view = setup({ every: "10s" }, { mode: "60s" })
  await advance(30_000)
  await view.set({ open: false })
  await view.set({ open: true })
  await view.set({ active: false })
  await view.set({ active: true })
  expect(view.source.calls).toHaveLength(1)
  await advance(30_000)
  expect(view.source.calls).toHaveLength(2)
})

it("under Paused, with a value, does not read on interval or reopen, but reads on first display, target change, refresh and reloads", async () => {
  for (const every of ["10s", "open"] as const) {
    const view = setup({ every }, { mode: "paused" })
    await advance(60_000)
    await view.set({ open: false })
    await view.set({ open: true })
    await view.set({ active: false })
    await view.set({ active: true })
    expect(view.source.calls).toHaveLength(1)

    await view.refresh()
    expect(view.source.calls).toHaveLength(2)
    await view.set({ reloads: 1 })
    expect(view.source.calls).toHaveLength(3)
    await view.set({ key: "b" })
    expect(view.source.calls).toHaveLength(4)
    view.unmount()
  }
})

it("on leaving Paused, reads once if the interval passed, and reads when shown if hidden", async () => {
  const view = setup({ every: "10s" }, { mode: "paused" })
  await advance(60_000)
  await view.setMode("auto")
  expect(view.source.calls).toHaveLength(2)

  await view.setMode("paused")
  await view.set({ active: false })
  await advance(60_000)
  await view.setMode("auto")
  expect(view.source.calls).toHaveLength(2)
  await view.set({ active: true })
  expect(view.source.calls).toHaveLength(3)
})

it("under Paused with no value, also reads interval ones on reopen, but not press or stopped ones", async () => {
  for (const [every, retryable, calls] of [
    ["10s", true, 2],
    ["open", true, 2],
    ["press", true, 1],
    ["10s", false, 1],
  ] as const) {
    const view = setup({ every, active: false }, { mode: "paused" })
    view.source.answers.push(refused(500, retryable))
    await view.set({ active: true })
    if (every === "press") await view.refresh()
    await advance(60_000)
    expect(view.source.calls).toHaveLength(1)
    await view.set({ open: false })
    await view.set({ open: true })
    expect(view.source.calls).toHaveLength(calls)
    view.unmount()
  }
})

it("returns reported progress only while reading, and shows no progress of a read from before the target changed", async () => {
  const reports: ((done: number) => void)[] = []
  const ends: (() => void)[] = []
  const { result, rerender } = renderHook(
    ({ key }) =>
      useRead<object>(
        (onProgress) => {
          reports.push((done) => onProgress({ done, total: 3 }))
          return new Promise((resolve) =>
            ends.push(() => resolve({ kind: "read", readAt: 1 })),
          )
        },
        { key, every: "open" },
      ),
    { initialProps: { key: "a" } },
  )
  expect(result.current.progress).toBeNull()
  act(() => reports[0](1))
  expect(result.current.progress).toEqual({ done: 1, total: 3 })
  rerender({ key: "b" })
  expect(result.current.progress).toBeNull()
  act(() => reports[0](2))
  expect(result.current.progress).toBeNull()
  act(() => reports[1](3))
  await act(async () => ends[1]())
  expect(result.current).toMatchObject({ loading: false, progress: null })
})

it("collectReads waits until the re-reads requested inside finish, without waiting for those not on screen", async () => {
  const shown = setup({ every: "open" })
  const hidden = setup({ every: "open", active: false })
  await advance(0)
  shown.source.hold = true
  const ended = vi.fn()
  act(() => {
    void collectReads(() => {
      shown.now.refresh()
      hidden.now.refresh()
    }).then(ended)
  })
  await advance(1_000)
  expect(ended).not.toHaveBeenCalled()
  await act(async () => shown.source.release[0]())
  expect(ended).toHaveBeenCalledTimes(1)
})

it("collectReads ends when the section being waited on leaves the UI", async () => {
  const view = setup({ every: "open" })
  await advance(0)
  view.source.hold = true
  const ended = vi.fn()
  act(() => {
    void collectReads(() => view.now.refresh()).then(ended)
  })
  await advance(0)
  view.unmount()
  await advance(0)
  expect(ended).toHaveBeenCalledTimes(1)
})
