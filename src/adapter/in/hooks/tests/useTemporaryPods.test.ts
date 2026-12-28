import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  nodeOrigin,
  podOrigin,
  useTemporaryPods,
} from "@/adapter/in/hooks/useTemporaryPods"
import type { TemporaryPod } from "@/domain/saved-cluster"
import { TEMPORARY_LABEL } from "@/domain/temporary-pod"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

interface Props {
  readOnly: boolean
  rejected?: boolean
  reconnects?: number
}

const MANIFEST = { metadata: { name: "web-debug-a", namespace: "shop" } }
const ORIGIN = {
  purpose: "debug-copy" as const,
  origin: "pod shop/web",
  container: "app",
}

const NOT_FOUND = {
  kind: "refused" as const,
  code: 404,
  error: "not found",
  retryable: false,
}

function render(
  answer: ClusterApi["createTemporaryPod"],
  {
    saved = [],
    heldElsewhere = [],
    found = NOT_FOUND,
  }: {
    saved?: TemporaryPod[]
    heldElsewhere?: string[]
    // Answer when reading a left-behind Pod.
    found?: Awaited<ReturnType<ClusterApi["readObject"]>>
  } = {},
) {
  const store = { pods: saved }
  const api = {
    createTemporaryPod: vi.fn(answer),
    releaseTemporaryPod: vi.fn(async () => {}),
    reviewAccess: vi.fn<ClusterApi["reviewAccess"]>(async () => ({
      kind: "read",
      readAt: 1,
      allowed: true,
      reason: "",
      evaluationError: "",
    })),
    deleteObject: vi.fn<ClusterApi["deleteObject"]>(async () => ({
      kind: "rejected",
      code: 409,
      error: "the UID in the precondition does not match",
      conflict: false,
      replaced: true,
      changed: false,
      causes: [],
    })),
    readObject: vi.fn<ClusterApi["readObject"]>(async () => found),
  }
  const onChanged = vi.fn()
  return {
    api,
    store,
    onChanged,
    ...renderHook(
      ({ readOnly, ...more }: Props) =>
        useTemporaryPods(
          api,
          "c1",
          readOnly,
          {
            pods: store.pods,
            change: (make) => {
              store.pods = make(store.pods)
            },
            isHeldElsewhere: (uid) => heldElsewhere.includes(uid),
          },
          more,
          onChanged,
        ),
      { initialProps: { readOnly: false } as Props },
    ),
  }
}

const done = (holdId: number | null) => ({
  outcome: {
    kind: "done" as const,
    object: { metadata: { uid: "u1" } },
    warnings: [],
  },
  holdId,
})

it("releases the registration that arrives if Read-only is set while creating, consistent with having said the Pod will remain", async () => {
  let answer = () => {}
  const { result, rerender, api } = render(
    () =>
      new Promise((resolve) => {
        answer = () => resolve(done(7))
      }),
  )
  act(() => void result.current.create(MANIFEST, ORIGIN, () => true))
  expect(result.current.pods).toMatchObject([
    { name: "web-debug-a", state: "creating" },
  ])
  rerender({ readOnly: true })
  rerender({ readOnly: false })
  await act(async () => answer())
  expect(result.current.pods).toMatchObject([
    { state: "ready", uid: "u1", held: false, holdId: null },
  ])
  expect(api.releaseTemporaryPod).toHaveBeenCalledWith("c1", 7)
})

it("holds a copy that could not be registered as one that remains even on close", async () => {
  const { result } = render(async () => done(null))
  await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
  expect(result.current.pods).toMatchObject([{ state: "ready", held: false }])
})

it("removes from the list if replaced by another Pod on delete, since the created one no longer exists", async () => {
  const { result, api } = render(async () => done(3))
  await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
  await act(() => result.current.remove(result.current.pods[0]))
  expect(result.current.pods).toEqual([])
  expect(api.releaseTemporaryPod).toHaveBeenCalledWith("c1", 3)
})

it("leaves the reason it could not be created on the row if the requesting screen can no longer show it", async () => {
  for (const shown of [true, false]) {
    const { result } = render(async () => {
      throw "exceeded quota"
    })
    await act(() => result.current.create(MANIFEST, ORIGIN, () => shown))
    expect(result.current.pods).toMatchObject(
      shown ? [] : [{ state: "failed", held: false, error: "exceeded quota" }],
    )
    expect(result.current.pods).toHaveLength(shown ? 0 : 1)
  }
})

it("keeps it apart from a refusal if the delete request gets no response or a code that may mean done", async () => {
  const rejected = (code: number) => ({
    kind: "rejected" as const,
    code,
    error: "no answer",
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  })
  for (const [outcome, state] of [
    [{ kind: "unanswered" as const, error: "no answer" }, "undeleted"],
    [rejected(504), "undeleted"],
    [rejected(403), "ready"],
  ] as const) {
    const { result, api } = render(async () => done(3))
    api.deleteObject.mockResolvedValue(outcome)
    await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
    await act(() => result.current.remove(result.current.pods[0]))
    expect(result.current.pods).toMatchObject([
      { state, held: true, holdId: 3, error: "no answer" },
    ])
    expect(api.releaseTemporaryPod).not.toHaveBeenCalled()
  }
})

it("holds a reason once delete permission is found missing, and asks again after reconnecting", async () => {
  const { result, rerender, api } = render(async () => done(7))
  const review = await api.reviewAccess("c1", {} as never)
  api.reviewAccess.mockResolvedValueOnce({ ...review, allowed: false } as never)
  await act(async () => {
    await result.current.create(MANIFEST, ORIGIN, () => true)
  })
  expect(result.current.pods[0]).toMatchObject({
    held: true,
    undeletable: "denied",
    denied: "You are not allowed to delete pods in namespace shop.",
  })
  // Even if authentication expires, does not say that reconnecting will allow deleting.
  await act(async () => rerender({ readOnly: false, rejected: true }))
  expect(result.current.pods[0].undeletable).toBe("denied")
  await act(async () => rerender({ readOnly: false, reconnects: 1 }))
  expect(result.current.pods[0]).toMatchObject({
    undeletable: null,
    denied: null,
  })
})

it("if authentication refusal blocks deletion, it remains until reconnect, which clears the reason", async () => {
  const { result, rerender, api } = render(async () => done(7))
  await act(async () => {
    await result.current.create(MANIFEST, ORIGIN, () => true)
  })
  api.deleteObject.mockResolvedValueOnce({
    kind: "rejected",
    code: 401,
    error: "Unauthorized",
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  })
  await act(() => result.current.remove(result.current.pods[0]))
  expect(result.current.pods[0]).toMatchObject({
    state: "ready",
    error: "Unauthorized",
    undeletable: "signIn",
  })
  await act(async () => rerender({ readOnly: false, reconnects: 1 }))
  expect(result.current.pods[0]).toMatchObject({ error: "", undeletable: null })
  // While requests are stopped, treated the same even if not tried.
  await act(async () =>
    rerender({ readOnly: false, reconnects: 1, rejected: true }),
  )
  expect(result.current.pods[0].undeletable).toBe("signIn")
})

const POD = { namespace: "shop", name: "web-debug-a", uid: "u1" }
const read = (metadata: object, spec: object = {}) => ({
  kind: "read" as const,
  readAt: 0,
  object: {
    metadata: { uid: "u1", ...metadata },
    spec: { containers: [{ name: "shell" }], ...spec },
  },
})
const labelled = (purpose: string) => ({
  labels: { [TEMPORARY_LABEL]: purpose },
})

it("keeps the uid in settings once created, and removes it when deleted or decided to keep", async () => {
  for (const act_ of ["remove", "keep"] as const) {
    const { result, store, onChanged } = render(async () => done(3))
    await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
    expect(store.pods).toEqual([POD])
    expect(onChanged).toHaveBeenCalledTimes(1)
    await act(async () => result.current[act_](result.current.pods[0]))
    expect(store.pods).toEqual([])
    expect(result.current.removed.has("u1")).toBe(act_ === "remove")
  }
})

it("decides whether to delete by how the terminal ended and the purpose", async () => {
  for (const [purpose, by, deleted] of [
    ["run", "user", true],
    ["run", "exited", false],
    ["run", "failed", false],
    ["node-shell", "user", true],
    ["node-shell", "exited", true],
    ["node-shell", "failed", false],
    ["debug-copy", "user", false],
    ["debug-copy", "exited", false],
    ["trial", "user", false],
  ] as const) {
    const { result, api } = render(async () => done(3))
    await act(() =>
      result.current.create(MANIFEST, { ...ORIGIN, purpose }, () => true),
    )
    await act(async () => result.current.onTerminalEnd("u1")(by))
    const calls = api.deleteObject.mock.calls.map(([, target]) => target.uid)
    expect(calls, `${purpose} ${by}`).toEqual(deleted ? ["u1"] : [])
    expect(result.current.pods).toHaveLength(deleted ? 0 : 1)
  }
})

it("after Read-only, checks only Pods Rust deletes and removes them once gone, showing those that remain", async () => {
  vi.useFakeTimers()
  for (const answer of ["gone", "stays", "refused"] as const) {
    const { result, rerender, api, store } = render(async () => done(3))
    await act(() =>
      result.current.create(
        MANIFEST,
        { ...ORIGIN, purpose: "node-shell" },
        () => true,
      ),
    )
    api.readObject.mockResolvedValue(
      answer === "gone"
        ? NOT_FOUND
        : answer === "stays"
          ? read(labelled("node-shell"))
          : { ...NOT_FOUND, code: 403, error: "forbidden" },
    )
    rerender({ readOnly: true })
    expect(result.current.pods).toMatchObject([
      { state: "checking", held: false },
    ])
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    if (answer === "gone") {
      expect(result.current.pods).toEqual([])
      expect(store.pods).toEqual([])
    } else {
      expect(result.current.pods).toMatchObject([
        { state: answer === "stays" ? "ready" : "undeleted", held: false },
      ])
      expect(store.pods).toEqual([POD])
    }
    // Not removed from the screen.
    expect(api.deleteObject).not.toHaveBeenCalled()
  }
})

it("holds Pods of other purposes as remaining once Read-only is set, and does not go to read them", async () => {
  for (const purpose of ["debug-copy", "run", "trial"] as const) {
    const { result, rerender, api } = render(async () => done(3))
    await act(() =>
      result.current.create(MANIFEST, { ...ORIGIN, purpose }, () => true),
    )
    rerender({ readOnly: true })
    expect(result.current.pods).toMatchObject([{ state: "ready", held: false }])
    expect(api.readObject).not.toHaveBeenCalled()
  }
})

const left = async (options: Parameters<typeof render>[1]) => {
  const rendered = render(async () => done(3), { saved: [POD], ...options })
  await act(async () => {})
  return rendered
}

it("on connect, reads Pods left in settings only once, and asks only about those whose uid matches", async () => {
  for (const { found, shown, kept } of [
    { found: NOT_FOUND, shown: false, kept: false },
    // Another Pod of the same name.
    { found: read({ uid: "other" }), shown: false, kept: false },
    { found: read(labelled("run")), shown: true, kept: true },
    // In the middle of disappearing.
    {
      found: read({ deletionTimestamp: "2026-12-23T00:00:00Z" }),
      shown: false,
      kept: true,
    },
  ]) {
    const { result, rerender, api, store } = await left({ found })
    expect(result.current.pods).toHaveLength(shown ? 1 : 0)
    expect(store.pods).toEqual(kept ? [POD] : [])
    rerender({ readOnly: true })
    rerender({ readOnly: true, reconnects: 1 })
    await act(async () => {})
    expect(api.readObject).toHaveBeenCalledTimes(1)
  }
  const { result } = await left({ found: read(labelled("run")) })
  expect(result.current.pods).toMatchObject([
    {
      earlier: true,
      held: false,
      purpose: "run",
      origin: podOrigin("shop", "web-debug-a"),
      container: "shell",
    },
  ])
  // A Pod for inspecting a Node is shown on the screen of the Node it was placed on.
  const node = await left({
    found: read(labelled("node-shell"), { nodeName: "n1" }),
  })
  expect(node.result.current.pods).toMatchObject([
    { purpose: "node-shell", origin: nodeOrigin("n1") },
  ])
})

it("does not show Pods used by another tab as left behind", async () => {
  const { result, api, store } = await left({
    found: read(labelled("run")),
    heldElsewhere: ["u1"],
  })
  expect(api.readObject).not.toHaveBeenCalled()
  expect(result.current.pods).toEqual([])
  expect(store.pods).toEqual([POD])
})

it("if existence cannot be read, says so and re-reads only on reconnect, keeping it in settings on close", async () => {
  const { result, rerender, api, store } = await left({
    found: { ...NOT_FOUND, code: 403, error: "forbidden" },
  })
  expect(result.current.pods).toMatchObject([
    { state: "unread", error: "forbidden" },
  ])
  api.readObject.mockResolvedValue(read(labelled("run")))
  rerender({ readOnly: false, reconnects: 1 })
  await act(async () => {})
  expect(result.current.pods).toMatchObject([{ state: "ready" }])
  expect(store.pods).toEqual([POD])

  const other = await left({ found: { ...NOT_FOUND, code: 403 } })
  act(() => other.result.current.keep(other.result.current.pods[0]))
  expect(other.result.current.pods).toEqual([])
  expect(other.store.pods).toEqual([POD])
})

it("keeps the previous row and registration if a second same-named one is refused, clearing it once recreated", async () => {
  for (const shown of [true, false]) {
    const { result, api, store } = render(async () => done(3))
    await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
    api.createTemporaryPod.mockResolvedValue({
      outcome: {
        kind: "rejected",
        code: 409,
        error: "already exists",
        conflict: false,
        replaced: false,
        changed: false,
        causes: [],
      },
      holdId: null,
    })
    await act(() => result.current.create(MANIFEST, ORIGIN, () => shown))
    const states = result.current.pods.map(({ state, uid }) => [state, uid])
    expect(states).toEqual([
      ["ready", "u1"],
      ...(shown ? [] : [["failed", ""]]),
    ])
    const ids = result.current.pods.map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(store.pods).toEqual([POD])
    expect(api.releaseTemporaryPod).not.toHaveBeenCalled()

    // If it could be created, the previous Pod has disappeared outside the screen.
    api.createTemporaryPod.mockResolvedValue({
      ...done(4),
      outcome: { ...done(4).outcome, object: { metadata: { uid: "u2" } } },
    })
    await act(() => result.current.create(MANIFEST, ORIGIN, () => true))
    expect(result.current.pods).toMatchObject([{ state: "ready", uid: "u2" }])
    expect(store.pods).toEqual([{ ...POD, uid: "u2" }])
    expect(api.releaseTemporaryPod).toHaveBeenCalledExactlyOnceWith("c1", 3)
  }
})
