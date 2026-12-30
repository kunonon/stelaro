import { act, cleanup, renderHook } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useChangeQueue } from "@/adapter/in/hooks/useChangeQueue"
import type { ChangeOutcome, QueuedChange, ResultLine } from "@/domain/change"
import { POD_KIND } from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const DONE: ChangeOutcome = { kind: "done", object: {}, warnings: [] }
const UNANSWERED: ChangeOutcome = { kind: "unanswered", error: "no response" }

function queued(
  name: string,
  send: QueuedChange["send"] = async () => DONE,
  extra: Partial<QueuedChange> & { uid?: string } = {},
) {
  const { uid = `uid-${name}`, ...rest } = extra
  return {
    target: { kind: POD_KIND, namespace: "shop", name, uid },
    done: `Deleted ${name}`,
    send: vi.fn(send),
    ...rest,
  }
}

function render() {
  const { result, unmount, rerender } = renderHook(
    ({ readOnly }) => useChangeQueue(readOnly),
    { wrapper: StrictMode, initialProps: { readOnly: false } },
  )
  return {
    result,
    setReadOnly: (readOnly: boolean) => rerender({ readOnly }),
    unmount,
    run: async (changes: QueuedChange[], stopOnFailure = false) => {
      await act(async () => {
        result.current.start(changes, { stopOnFailure })
      })
      return result.current.items.map(({ state }) => state)
    },
  }
}

it("sends one at a time after the previous result, holding the remaining count and per-target results", async () => {
  const replies: (() => void)[] = []
  const slow = () =>
    new Promise<ChangeOutcome>((resolve) => {
      replies.push(() => resolve(DONE))
    })
  const [first, second] = [queued("a", slow), queued("b", slow)]
  const { result, run } = render()
  expect(await run([first, second])).toEqual(["sending", "waiting"])
  expect(result.current.remaining).toBe(2)
  expect(second.send).not.toHaveBeenCalled()
  // Does not start the next one while running
  const other = queued("c")
  expect(result.current.start([other], { stopOnFailure: false })).toBe(false)

  await act(async () => replies[0]())
  expect(result.current.remaining).toBe(1)
  expect(result.current.items[0]).toEqual({
    target: first.target,
    state: "done",
    line: { tone: "done", text: "Deleted a" },
  })
  await act(async () => replies[1]())
  expect(result.current.remaining).toBe(0)
  expect(other.send).not.toHaveBeenCalled()
  // Can start again after finishing
  expect(await run([other])).toEqual(["done"])
})

it("one rejected and one of unknown completion count as failures, stopping the rest only when chosen", async () => {
  const changes = () => [
    queued("a"),
    queued("b", async () => UNANSWERED),
    queued("c"),
  ]
  const { run } = render()
  expect(await run(changes())).toEqual(["done", "failed", "done"])
  expect(await run(changes(), true)).toEqual(["done", "failed", "notSent"])
})

it("a target announced as not sent counts as not sent with a reason, not failed, and does not stop the rest", async () => {
  const skipped = queued("a", undefined, {
    skip: "Update strategy is OnDelete",
  })
  const { result, run } = render()
  expect(await run([skipped, queued("b")], true)).toEqual(["notSent", "done"])
  expect(skipped.send).not.toHaveBeenCalled()
  expect(result.current.items[0].line).toEqual({
    tone: "note",
    text: "Update strategy is OnDelete",
  })
})

it("a target without uid or with a send problem is not sent and fails alone", async () => {
  const noUid = queued("a", undefined, { uid: "" })
  const invalid = queued("b", undefined, {
    problem: "the value is not a number",
  })
  const { result, run } = render()
  expect(await run([noUid, invalid, queued("c")])).toEqual([
    "failed",
    "failed",
    "done",
  ])
  expect(noUid.send).not.toHaveBeenCalled()
  expect(invalid.send).not.toHaveBeenCalled()
  expect(result.current.items.map(({ line }) => line?.detail)).toEqual([
    "The UID of this resource is not known, so nothing was sent; wait for it to load, or refresh, and try again",
    "The value is not a number",
    undefined,
  ])
})

it("ending with an exception (Read-only, disconnect) always stops the rest", async () => {
  const last = queued("b")
  const { result, run } = render()
  const states = await run([
    queued("a", async () => {
      throw "read-only mode is on"
    }),
    last,
  ])
  expect(states).toEqual(["failed", "notSent"])
  expect(result.current.items[0].line?.detail).toBe("Read-only mode is on")
  expect(last.send).not.toHaveBeenCalled()
})

it("stop waits for the result of the one sent and does not send the rest", async () => {
  let reply = () => {}
  const first = queued(
    "a",
    () =>
      new Promise((resolve) => {
        reply = () => resolve(DONE)
      }),
  )
  const last = queued("b")
  const { result, run } = render()
  await run([first, last])
  act(() => result.current.stop())
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "sending",
    "notSent",
  ])
  expect(result.current.remaining).toBe(1)
  await act(async () => reply())
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "done",
    "notSent",
  ])
  expect(last.send).not.toHaveBeenCalled()
})

it("when the tab closes, the rest is not sent", async () => {
  let reply = () => {}
  const first = queued(
    "a",
    () =>
      new Promise((resolve) => {
        reply = () => resolve(DONE)
      }),
  )
  const last = queued("b")
  const { run, unmount } = render()
  await run([first, last])
  unmount()
  await act(async () => reply())
  expect(last.send).not.toHaveBeenCalled()
})

it("if Read-only while sending one, the rest is not sent even if Writable again before it ends", async () => {
  let finish: (outcome: ChangeOutcome) => void = () => {}
  const { result, setReadOnly, run } = render()
  const first = queued(
    "a",
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const second = queued("b")
  await run([first, second])
  expect(result.current.waiting).toBe(1)

  setReadOnly(true)
  setReadOnly(false)
  expect(result.current.waiting).toBe(0)
  await act(async () => finish(DONE))
  expect(second.send).not.toHaveBeenCalled()
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "done",
    "notSent",
  ])

  act(() => result.current.clear())
  expect(result.current.items).toEqual([])
})

it("holds what is being done, and separates things already gone before deletion from deleted ones", async () => {
  const { result } = render()
  await act(async () => {
    result.current.start(
      [
        queued("a"),
        queued("b", async () => ({ kind: "done", object: null, warnings: [] })),
      ],
      { stopOnFailure: false, label: "Delete 2 Pods" },
    )
  })
  expect(result.current.label).toBe("Delete 2 Pods")
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "done",
    "gone",
  ])
})

describe("a target not yet sendable", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 12))
  })
  afterEach(() => vi.useRealTimers())
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  const states = (queue: ReturnType<typeof render>["result"]) =>
    queue.current.items.map(({ state }) => state)

  it("sends others first while showing the reason, then sends after a delay", async () => {
    let ready = false
    const held = queued("a", undefined, {
      hold: async () => (ready ? null : { text: "Waiting for web" }),
    })
    const other = queued("b")
    const { result, run } = render()
    expect(await run([held, other])).toEqual(["waiting", "done"])
    expect(result.current.items[0].line?.text).toBe("Waiting for web")
    expect(result.current.waiting).toBe(1)
    ready = true
    await pass(2_000)
    expect(states(result)).toEqual(["done", "done"])
    expect(held.send).toHaveBeenCalledTimes(1)
    expect(result.current.remaining).toBe(0)
  })

  it("a rejection that passes after waiting is resent instead of failed", async () => {
    const outcomes: ChangeOutcome[] = [UNANSWERED, DONE]
    const change = queued("a", async () => outcomes.shift() ?? DONE, {
      heldBy: ({ kind }) => (kind === "done" ? null : { text: "refused" }),
    })
    const { result, run } = render()
    expect(await run([change], true)).toEqual(["waiting"])
    await pass(2_000)
    expect(states(result)).toEqual(["done"])
    expect(change.send).toHaveBeenCalledTimes(2)
  })

  it("stopping, Read-only or unmount during the wait sends no more", async () => {
    for (const how of ["stop", "readOnly", "unmount"] as const) {
      let ready = false
      const change = queued("a", undefined, {
        hold: async () => (ready ? null : { text: "Waiting" }),
      })
      const { result, run, setReadOnly, unmount } = render()
      await run([change])
      act(() => {
        if (how === "stop") result.current.stop()
        else if (how === "readOnly") setReadOnly(true)
        else unmount()
      })
      ready = true
      await pass(60_000)
      expect(change.send).not.toHaveBeenCalled()
      if (how !== "unmount") {
        expect(states(result)).toEqual(["notSent"])
        // It has finished, so the next can start
        expect(result.current.start([], { stopOnFailure: false })).toBe(true)
      }
    }
  })

  it("stopping while checking whether it can be sent does not send", async () => {
    let answer = () => {}
    const change = queued("a", undefined, {
      hold: () =>
        new Promise((resolve) => {
          answer = () => resolve(null)
        }),
    })
    const { result, run } = render()
    await run([change])
    act(() => result.current.stop())
    await act(async () => answer())
    expect(change.send).not.toHaveBeenCalled()
    expect(states(result)).toEqual(["notSent"])
  })

  it("the 10 minutes are counted overall and reset when something is sent or the state changes", async () => {
    let step = 0
    const slow = queued("slow", undefined, {
      hold: async () => (step >= 2 ? null : { text: "Waiting for web" }),
    })
    const stuck = queued("stuck", undefined, {
      hold: async () => ({ text: "Waiting for db", seen: String(step) }),
    })
    const { result, run } = render()
    await run([slow, stuck])
    await pass(9 * 60_000)
    step = 1
    await pass(9 * 60_000)
    step = 2
    // 18 minutes after starting, not yet cut off
    await pass(5_000)
    expect(states(result)).toEqual(["done", "waiting"])
    await pass(9 * 60_000)
    expect(states(result)).toEqual(["done", "waiting"])
    await pass(90_000)
    expect(states(result)).toEqual(["done", "failed"])
    expect(result.current.items[1].line).toEqual({
      tone: "failed",
      text: "No change for 10 minutes. Stopped trying",
      detail: "Waiting for db",
    })
    expect(result.current.remaining).toBe(0)
  })
})

it("if a target with stopsOn fails, the rest is not sent; other failures continue", async () => {
  const failed = async () => UNANSWERED
  const { run } = render()
  const last = queued("c")
  expect(
    await run([
      queued("a", failed),
      queued("b", failed, { stopsOn: () => true }),
      last,
    ]),
  ).toEqual(["failed", "failed", "notSent"])
  expect(last.send).not.toHaveBeenCalled()
})

it("returns the leftover state text only while there is a remainder", async () => {
  const { result } = render()
  await act(async () => {
    result.current.start(
      [queued("a", () => new Promise(() => {})), queued("b")],
      { stopOnFailure: false, id: "d1", leaves: "Node n1 stays cordoned." },
    )
  })
  expect(result.current.id).toBe("d1")
  expect(result.current.leaves).toBe("Node n1 stays cordoned.")
  act(() => result.current.stop())
  expect(result.current.leaves).toBe("")
})

// A change whose follow result the test decides
function followed(name: string, extra: Partial<QueuedChange> = {}) {
  const state: { line: ResultLine } = {
    line: { tone: "progress", text: "0 of 2 ready" },
  }
  const change = queued(name, undefined, {
    follow: {
      read: async () => state.line,
      judge: (line) => line as ResultLine,
    },
    ...extra,
  })
  return { change, state }
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it("a change with follow is followed to completion before sending the next", async () => {
  vi.useFakeTimers()
  const [first, second] = [followed("a"), followed("b")]
  const { result, run } = render()
  await run([first.change, second.change], true)
  await tick(0)
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "following",
    "waiting",
  ])
  expect(result.current.items[0].line?.text).toBe("0 of 2 ready")
  expect(result.current.remaining).toBe(2)
  expect(result.current.busy).toContain("Other changes are still in progress")

  first.state.line = { tone: "done", text: "Restarted. 2 of 2 ready" }
  await tick(2_000)
  await tick(0)
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "done",
    "following",
  ])
  expect(result.current.items[0].line?.text).toBe("Restarted. 2 of 2 ready")

  second.state.line = { tone: "done", text: "Restarted" }
  await tick(2_000)
  expect(result.current.remaining).toBe(0)
  expect(result.current.busy).toBeNull()
})

it.each<[string, ResultLine]>([
  [
    "expired",
    { tone: "failed", text: "The rollout stopped", recoverable: true },
  ],
  ["paused", { tone: "note", text: "Paused" }],
])(
  "if following does not end in done (%s), the rest is not sent",
  async (_, line) => {
    vi.useFakeTimers()
    const first = followed("a")
    const last = queued("b")
    const { result, run } = render()
    await run([first.change, last], true)
    first.state.line = line
    await tick(2_000)
    expect(result.current.items.map(({ state }) => state)).toEqual([
      "failed",
      "notSent",
    ])
    expect(result.current.items[0].line?.text).toBe(line.text)
    expect(last.send).not.toHaveBeenCalled()
  },
)

it("if nothing changes for 10 minutes while following, stops as a failure", async () => {
  vi.useFakeTimers()
  const first = followed("a")
  const last = queued("b")
  const { result, run } = render()
  await run([first.change, last], true)
  await tick(11 * 60_000)
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "failed",
    "notSent",
  ])
  expect(result.current.items[0].line?.text).toContain("No change for 10")
})

it.each(["stop", "readOnly"])(
  "%s while following ends without waiting for the result, and the next can start at once",
  async (how) => {
    vi.useFakeTimers()
    const first = followed("a")
    const last = queued("b")
    const { result, setReadOnly, run } = render()
    await run([first.change, last], true)
    await tick(0)
    act(() => {
      if (how === "stop") result.current.stop()
      else setReadOnly(true)
    })
    expect(result.current.items.map(({ state }) => state)).toEqual([
      "unchecked",
      "notSent",
    ])
    expect(result.current.items[0].line).toEqual({
      tone: "note",
      text: "The change was sent. Its progress was not checked to the end.",
    })
    expect(result.current.remaining).toBe(0)

    setReadOnly(false)
    expect(await run([queued("c")])).toEqual(["done"])
    // The result of the stopped follow does not leak into the next process
    first.state.line = { tone: "failed", text: "late" }
    await tick(10_000)
    expect(result.current.items.map(({ state }) => state)).toEqual(["done"])
    expect(last.send).not.toHaveBeenCalled()
  },
)

it("while following the last one, the next process can start", async () => {
  vi.useFakeTimers()
  const only = followed("a")
  const { result, run } = render()
  await run([only.change], true)
  await tick(0)
  expect(result.current.remaining).toBe(1)
  expect(result.current.busy).toBeNull()
  expect(await run([queued("b"), queued("c")])).toEqual(["done", "done"])
  only.state.line = { tone: "failed", text: "late" }
  await tick(10_000)
  expect(result.current.items.map(({ state }) => state)).toEqual([
    "done",
    "done",
  ])
})

it("stopping while sending does not start following", async () => {
  vi.useFakeTimers()
  let reply = () => {}
  const first = followed("a", {
    send: () =>
      new Promise((resolve) => {
        reply = () => resolve(DONE)
      }),
  })
  const { result, run } = render()
  await run([first.change], true)
  act(() => result.current.stop())
  await act(async () => reply())
  expect(result.current.items[0].state).toBe("unchecked")
  expect(result.current.items[0].line?.tone).toBe("note")
  expect(result.current.remaining).toBe(0)
})
