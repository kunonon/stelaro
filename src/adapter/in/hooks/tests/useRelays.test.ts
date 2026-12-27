import { act, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { expect, it, vi } from "vitest"
import { PortForwardsContext } from "@/adapter/in/hooks/usePortForwards"
import { useRelays } from "@/adapter/in/hooks/useRelays"
import type { PortForward } from "@/domain/port-forward"
import type { ClusterApi } from "@/port/cluster-api"

const request = {
  host: "db.internal",
  port: 5432,
  namespace: "shop",
  image: "socat",
  hours: 1,
  localPort: null,
}
const job = { metadata: { name: "relay-1", uid: "j1" } }
const forward = (id: number) =>
  ({ id, localPort: 15432, connectionId: "c" }) as PortForward
const pod = (state: object, phase = "Pending") => ({
  kind: "read" as const,
  readAt: 0,
  table: {
    columns: [],
    truncated: false,
    rows: [
      {
        key: "p",
        name: "relay-1-abc",
        namespace: "shop",
        cells: [],
        object: {
          metadata: { name: "relay-1-abc", uid: "p1" },
          status: { phase, containerStatuses: [{ state }] },
        },
      },
    ],
  },
})
const RUNNING = pod({ running: {} }, "Running")

function setup() {
  let next: (() => void) | null = null
  const api = {
    createRelay: vi.fn<ClusterApi["createRelay"]>(async () => ({
      outcome: { kind: "done", object: job, warnings: [] },
      holdId: 7,
    })),
    releaseTemporaryPod: vi.fn(async () => {}),
    deleteObject: vi.fn<ClusterApi["deleteObject"]>(async () => ({
      kind: "done",
      object: null,
      warnings: [],
    })),
    readObject: vi.fn<ClusterApi["readObject"]>(async () => ({
      kind: "refused",
      code: 404,
      error: "gone",
      retryable: false,
    })),
    readObjects: vi.fn<ClusterApi["readObjects"]>(async () => RUNNING),
    startPortForward: vi.fn<ClusterApi["startPortForward"]>(async () => ({
      kind: "started",
      forward: forward(3),
    })),
    stopPortForward: vi.fn(async () => {}),
  }
  let forwards: PortForward[] = [forward(3)]
  const wait = () =>
    new Promise<void>((resolve) => {
      next = resolve
    })
  const view = renderHook(
    ({ readOnly }: { readOnly: boolean }) =>
      useRelays(api, "c", readOnly, () => "dev", wait),
    {
      initialProps: { readOnly: false },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          PortForwardsContext,
          { value: { forwards, error: "" } },
          children,
        ),
    },
  )
  const start = (shows = true) =>
    act(() => view.result.current.start(request, job, () => shows))
  return {
    ...view,
    api,
    start,
    // Lets the time until the next read pass without waiting.
    tick: () => act(async () => next?.()),
    list: (now: PortForward[]) => {
      forwards = now
      view.rerender({ readOnly: false })
    },
    entry: () => view.result.current.relays[0],
  }
}

it("creates a Job, waits showing the reason until the Pod runs, and forwards to that Pod once running", async () => {
  const { api, start, tick, entry } = setup()
  api.readObjects.mockResolvedValueOnce(
    pod({ waiting: { reason: "ImagePullBackOff", message: "not found" } }),
  )
  expect(await start()).toBe("")
  expect(entry()).toMatchObject({
    state: "starting",
    waiting: "ImagePullBackOff: not found",
  })
  expect(api.startPortForward).not.toHaveBeenCalled()
  await tick()
  expect(entry()).toMatchObject({
    state: "ready",
    waiting: "",
    localPort: 15432,
  })
  expect(api.startPortForward).toHaveBeenCalledWith("c", {
    namespace: "shop",
    target: { kind: "/Pod", name: "relay-1-abc" },
    port: 10000,
    localPort: null,
  })
})

it("shows creating while waiting for the response, and does not say it was created before it arrives", async () => {
  const { api, result, entry } = setup()
  api.createRelay.mockReturnValue(new Promise(() => {}))
  act(() => void result.current.start(request, job, () => true))
  expect(entry().state).toBe("creating")
  // Until creation finishes, it is unknown what to delete.
  act(() => result.current.stop(entry().id))
  expect(api.deleteObject).not.toHaveBeenCalled()
})

it("Stop closes the local port and deletes the Job after verifying uid, without sending twice while waiting", async () => {
  const { api, result, start, entry } = setup()
  await start()
  let answer: (() => void) | undefined
  api.deleteObject.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = () => resolve({ kind: "done", object: null, warnings: [] })
    }),
  )
  const { id } = entry()
  act(() => result.current.stop(id))
  expect(entry().state).toBe("stopping")
  act(() => result.current.stop(id))
  expect(api.stopPortForward).toHaveBeenCalledExactlyOnceWith(3)
  expect(api.deleteObject).toHaveBeenCalledTimes(1)
  expect(api.deleteObject.mock.calls[0]).toMatchObject([
    "c",
    { namespace: "shop", name: "relay-1", uid: "j1" },
    { purpose: "delete", propagation: "background" },
  ])
  await act(async () => answer?.())
  expect(result.current.relays).toEqual([])
  expect(api.releaseTemporaryPod).toHaveBeenCalledWith("c", 7)
})

it("shows the reason on the remaining Job's row when it cannot be deleted, and allows deleting again", async () => {
  const { api, result, start, entry } = setup()
  await start()
  api.deleteObject.mockResolvedValueOnce({
    kind: "unanswered",
    error: "timed out",
  })
  await act(async () => result.current.stop(entry().id))
  expect(entry()).toMatchObject({ state: "left", error: "timed out" })
  expect(entry().goneAt).toBeGreaterThan(Date.now())
  expect(api.releaseTemporaryPod).not.toHaveBeenCalled()
  await act(async () => result.current.stop(entry().id))
  expect(result.current.relays).toEqual([])
})

it("also deletes the Job when only the local port is stopped from the forward list", async () => {
  const { api, start, list, result } = setup()
  await start()
  expect(api.deleteObject).not.toHaveBeenCalled()
  await act(async () => list([]))
  expect(api.deleteObject).toHaveBeenCalledTimes(1)
  expect(result.current.relays).toEqual([])
})

it("does not delete by itself when made Read-only, and checks whether Rust deleted it", async () => {
  const { api, start, rerender, result, entry, tick } = setup()
  await start()
  api.readObject.mockResolvedValueOnce({
    kind: "read",
    readAt: 0,
    object: { metadata: { uid: "j1" } },
  })
  await act(async () => rerender({ readOnly: true }))
  expect(entry().state).toBe("checking")
  expect(api.stopPortForward).toHaveBeenCalledWith(3)
  await tick()
  expect(result.current.relays).toEqual([])
  expect(api.deleteObject).not.toHaveBeenCalled()
})

it("shows the reason when the local port is in use, and can restart with a free number", async () => {
  const { api, start, result, entry } = setup()
  api.startPortForward.mockResolvedValueOnce({
    kind: "portInUse",
    localPort: 9999,
  })
  await start()
  expect(entry()).toMatchObject({ state: "starting", portInUse: true })
  expect(entry().error).toContain("Local port 9999 is used by")
  await act(async () => result.current.onFreePort(entry().id))
  expect(entry()).toMatchObject({ state: "ready", error: "" })
})

it("returns the reason it could not be created to the requesting pane, and keeps it on the row if the pane is gone", async () => {
  const { api, start, result, entry } = setup()
  api.createRelay.mockRejectedValue("the tab is read-only")
  expect(await start()).toBe("Nothing was created: the tab is read-only")
  expect(result.current.relays).toEqual([])
  await start(false)
  expect(entry()).toMatchObject({
    state: "failed",
    error: "the tab is read-only",
  })
})

it("stops waiting and shows the reason when the Pod finishes", async () => {
  const { api, start, entry } = setup()
  api.readObjects.mockResolvedValue(
    pod(
      { terminated: { reason: "StartError", message: "no socat" } },
      "Failed",
    ),
  )
  await start()
  expect(entry()).toMatchObject({ state: "starting", error: "no socat" })
  expect(api.startPortForward).not.toHaveBeenCalled()
})
