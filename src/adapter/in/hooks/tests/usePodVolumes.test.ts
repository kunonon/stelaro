import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { usePodVolumes } from "@/adapter/in/hooks/usePodVolumes"
import {
  NODE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const podOn = (nodeName: string | undefined, claims = ["data"]) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web", namespace: "shop", uid: "u1" },
  spec: {
    containers: [{ name: "app" }],
    ...(nodeName && { nodeName }),
    volumes: claims.map((claimName, at) => ({
      name: `store-${at}`,
      persistentVolumeClaim: { claimName },
    })),
  },
  status: { phase: "Pending" },
})
const LOCAL = {
  local: { path: "/data" },
  nodeAffinity: {
    required: {
      nodeSelectorTerms: [
        { matchExpressions: [{ key: "zone", operator: "In", values: ["a"] }] },
      ],
    },
  },
}

function setup(
  object: object,
  {
    volume = { csi: { driver: "d" } } as object,
    denied = [] as string[],
    open = true,
  } = {},
) {
  const lists: Record<string, object[]> = {
    volumeattachments: [
      {
        spec: { nodeName: "n2", source: { persistentVolumeName: "pv1" } },
        status: { attached: true },
      },
    ],
    nodes: [
      { metadata: { name: "n1", labels: { zone: "a" } } },
      { metadata: { name: "n2", labels: { zone: "b" } } },
    ],
    pods: [],
  }
  const objects: Record<string, object> = {
    persistentvolumeclaims: {
      metadata: { name: "data" },
      spec: { volumeName: "pv1", accessModes: ["ReadWriteOnce"] },
      status: { phase: "Bound" },
    },
    persistentvolumes: { spec: volume },
    nodes: { metadata: { name: "n2" } },
  }
  const answer = (plural: string, value: object) =>
    denied.includes(plural)
      ? {
          kind: "refused",
          code: 403,
          error: `${plural} is forbidden`,
          retryable: false,
        }
      : { kind: "read", readAt: 1, ...value }
  const readObject = vi.fn(async (_: string, { kind }: ResourceRef) =>
    answer(kind.plural, { object: objects[kind.plural] }),
  )
  const readObjects = vi.fn(async (_: string, { plural }: ResourceKind) =>
    answer(plural, {
      table: {
        rows: lists[plural].map((object) => ({ object })),
        truncated: false,
      },
    }),
  )
  const refusals = new Map<string, string>()
  const context = {
    api: { readObject, readObjects },
    connectionId: "c1",
    target: { kind: POD_KIND, namespace: "shop", name: "web" },
    object,
    live: true,
    reconnects: 0,
    refusals,
    isOpen: () => open,
    brief: (reason: string) => reason,
  }
  const view = renderHook(
    (change: object) =>
      usePodVolumes({ ...context, ...change } as unknown as DetailContext),
    { initialProps: {} },
  )
  return {
    ...view,
    listed: () => readObjects.mock.calls.map(([, { plural }]) => plural),
    readObject,
    refusals,
    now: () => view.result.current,
  }
}

it("returns null and reads nothing for Pods not using PVCs and for other kinds", () => {
  const view = setup(podOn("n1", []))
  expect(view.now()).toBeNull()
  view.rerender({
    target: { kind: NODE_KIND, namespace: null, name: "n1" },
    object: podOn("n1"),
  })
  expect(view.now()).toBeNull()
  expect(view.readObject).not.toHaveBeenCalled()
  expect(view.listed()).toEqual([])
  // Does not read while the section is closed either.
  const closed = setup(podOn("n1"), { open: false })
  expect(closed.now()).not.toBeNull()
  expect(closed.readObject).not.toHaveBeenCalled()
})

it("reads the other Node and the Pods of the same namespace when attached to another Node", async () => {
  const view = setup(podOn("n1"))
  await waitFor(() => expect(view.now()?.troubles).toHaveLength(1))
  expect(view.now()?.lines).toMatchObject([
    { claim: "data", status: "Bound", volumeName: "pv1", attached: "n2" },
  ])
  expect(view.listed()).toEqual(["volumeattachments", "pods"])
  expect(view.now()?.placeKinds).toEqual(["Attachments", "Nodes"])
  expect(view.now()?.nodes).toBeNull()
})

it("re-reads VolumeAttachments every 60 seconds only while waiting for the Pod to start running", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const view = setup(podOn("n1"))
  const count = () =>
    view.listed().filter((plural) => plural === "volumeattachments").length
  await waitFor(() => expect(count()).toBe(1))
  await act(async () => vi.advanceTimersByTimeAsync(61_000))
  expect(count()).toBe(2)
  view.rerender({ object: { ...podOn("n1"), status: { phase: "Running" } } })
  await waitFor(() => expect(count()).toBe(3))
  await act(async () => vi.advanceTimersByTimeAsync(180_000))
  expect(count()).toBe(3)
})

it("does not read Nodes and Pods when there is no mismatch", async () => {
  const view = setup(podOn("n2"))
  await waitFor(() => expect(view.now()?.lines[0].attached).toBe("n2"))
  expect(view.listed()).toEqual(["volumeattachments"])
  expect(view.now()?.placeKinds).toEqual(["Attachments"])
  expect(view.now()?.troubles).toEqual([])
})

it("lists the Nodes matching the PV conditions for a Pod with no Node decided, and does not read VolumeAttachments for local", async () => {
  const view = setup(podOn(undefined), { volume: LOCAL })
  await waitFor(() =>
    expect(view.now()?.nodes?.rows?.map(({ name }) => name)).toEqual(["n1"]),
  )
  expect(view.now()?.nodes?.conditions).toEqual([
    { claim: "data", text: "zone=a" },
  ])
  expect(view.listed()).toEqual(["nodes"])
  expect(view.now()?.placeKinds).toEqual(["Nodes"])
  // Once the Node is decided, the condition table is not shown and Nodes are not read either.
  const placed = setup(podOn("n1"), { volume: LOCAL })
  await waitFor(() =>
    expect(placed.now()?.lines[0].attached).toBe("Not needed (on the node)"),
  )
  expect(placed.now()?.nodes).toBeNull()
  expect(placed.listed()).toEqual([])
})

it("shows the reason for unreadable stages and keeps the readable ones", async () => {
  const view = setup(podOn("n1"), {
    denied: ["persistentvolumes", "volumeattachments"],
  })
  await waitFor(() =>
    expect(view.now()?.notes).toEqual([
      "Could not read VolumeAttachments: volumeattachments is forbidden",
    ]),
  )
  expect(view.now()?.lines).toMatchObject([
    {
      status: "Bound",
      volumeNote: "Could not read: persistentvolumes is forbidden",
      attached: "Can't tell",
    },
  ])
  const nodes = setup(podOn(undefined), { volume: LOCAL, denied: ["nodes"] })
  await waitFor(() =>
    expect(nodes.now()?.nodesNote).toBe(
      "Could not read nodes: nodes is forbidden",
    ),
  )
  expect(nodes.now()?.nodes?.rows).toBeNull()
})

it("reads Nodes when the PV is read later and the Node conditions become known", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const denied = ["persistentvolumes"]
  const view = setup(podOn(undefined), { volume: LOCAL, denied })
  await waitFor(() => expect(view.listed()).toEqual(["volumeattachments"]))
  denied.pop()
  // Temporary failures are not remembered, so clears the remembered 403 to get the same state.
  view.refusals.clear()
  await act(async () => vi.advanceTimersByTimeAsync(61_000))
  await waitFor(() =>
    expect(view.now()?.nodes?.rows?.map(({ name }) => name)).toEqual(["n1"]),
  )
  expect(view.listed().filter((plural) => plural === "nodes")).toHaveLength(1)
})

it("explains only once when the same PVC is used by two volumes", async () => {
  const view = setup(podOn("n1", ["data", "data"]))
  await waitFor(() => expect(view.now()?.troubles).toHaveLength(1))
  expect(view.now()?.lines).toHaveLength(2)
})
