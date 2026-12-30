import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useStorage } from "@/adapter/in/hooks/useStorage"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import {
  PERSISTENT_VOLUME_CLAIM_KIND,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const SNAPSHOT_KIND: ResourceKind = {
  group: "snapshot.storage.k8s.io",
  version: "v1",
  kind: "VolumeSnapshot",
  plural: "volumesnapshots",
  namespaced: true,
  label: "VolumeSnapshot",
}
const claim = {
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: { name: "data-db-0", namespace: "shop", uid: "u1" },
  spec: {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: "10Gi" } },
    storageClassName: "fast",
    volumeName: "pv1",
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" } },
}
const db = {
  apiVersion: "apps/v1",
  kind: "StatefulSet",
  metadata: { name: "db" },
  spec: { volumeClaimTemplates: [{ metadata: { name: "data" } }] },
}
const usedBy = (extra: object = {}) =>
  ({
    pods: [],
    podsNote: "",
    workloads: [],
    statefulSetsNote: "",
    readAt: 1,
    ...extra,
  }) as unknown as UsedBySection
const refused = (code: number, error: string) => ({
  kind: "refused" as const,
  code,
  error,
  retryable: false,
})
const table = (objects: object[], truncated = false) => ({
  kind: "read" as const,
  readAt: 1,
  table: {
    columns: [],
    rows: objects.map((object) => ({ object })),
    truncated,
  },
})
const OBJECTS: Record<string, object> = {
  persistentvolumes: {
    spec: {
      persistentVolumeReclaimPolicy: "Delete",
      csi: { driver: "d1" },
    },
  },
  storageclasses: { provisioner: "d1", allowVolumeExpansion: true },
}

function setup(
  extra: Partial<DetailContext> = {},
  used: UsedBySection | null = usedBy(),
) {
  const state = { open: true, snapshots: table([]) as object }
  const readObject = vi.fn(
    async (_: string, { kind }: ResourceRef): Promise<object> => ({
      kind: "read",
      readAt: 1,
      object: OBJECTS[kind.plural],
    }),
  )
  const readObjects = vi.fn(async (_: string, { plural }: ResourceKind) =>
    plural === "volumesnapshots"
      ? state.snapshots
      : table([
          claim,
          { ...claim, metadata: { name: "data-db-1" } },
          { ...claim, metadata: { name: "other" } },
        ]),
  )
  const openTool = vi.fn()
  const refusals = new Map<string, string>()
  const target = {
    kind: PERSISTENT_VOLUME_CLAIM_KIND,
    namespace: "shop",
    name: "data-db-0",
  }
  const view = renderHook(
    ({ change, used }: { change: object; used: UsedBySection | null }) =>
      useStorage(
        {
          api: { readObject, readObjects },
          connectionId: "c1",
          target,
          object: claim,
          events: null,
          kinds: [],
          kindList: { unread: false, error: "", failed: [] },
          live: true,
          reconnects: 0,
          refusals,
          created: [],
          readOnly: false,
          isOpen: () => state.open,
          brief: (reason: string) => reason,
          openTool,
          ...extra,
          ...change,
        } as unknown as DetailContext,
        used,
      ),
    { initialProps: { change: {}, used } },
  )
  return {
    ...view,
    state,
    readObject,
    readObjects,
    openTool,
    now: () => view.result.current,
    update: (change: object, next = used) =>
      view.rerender({ change, used: next }),
  }
}

it("for a PVC, reads one PV and one StorageClass, and no lists when no Pod uses it and there is no snapshot API", async () => {
  const view = setup()
  await waitFor(() => expect(view.now()?.details?.reclaimPolicy).toBe("Delete"))
  expect(view.now()?.storageClass.state).toBe("found")
  expect(view.now()?.expandBlocker).toBeNull()
  expect(view.now()?.snapshots).toBeNull()
  expect(view.readObject.mock.calls.map(([, { name }]) => name).sort()).toEqual(
    ["fast", "pv1"],
  )
  expect(view.readObjects).not.toHaveBeenCalled()
})

it("reads not a single item for non-PVC kinds and while the section is closed", () => {
  const other = setup({
    target: {
      kind: { ...PERSISTENT_VOLUME_CLAIM_KIND, group: "example.com" },
      namespace: "shop",
      name: "data-db-0",
    },
  })
  expect(other.now()).toBeNull()
  const closed = setup({ isOpen: () => false, kinds: [SNAPSHOT_KIND] })
  expect(closed.now()).not.toBeNull()
  for (const { readObject, readObjects } of [other, closed]) {
    expect(readObject).not.toHaveBeenCalled()
    expect(readObjects).not.toHaveBeenCalled()
  }
})

it("shows a reason without PV read permission, plus the StorageClass policy; a remembered 403 waits for Refresh", async () => {
  const view = setup()
  view.unmount()
  const denied = setup()
  denied.readObject.mockImplementation(async (_, { kind }) =>
    kind.plural === "persistentvolumes"
      ? refused(403, "persistentvolumes is forbidden")
      : { kind: "read", readAt: 1, object: OBJECTS.storageclasses },
  )
  act(() => denied.now()?.refresh())
  await waitFor(() =>
    expect(denied.now()?.volume).toEqual({
      state: "unknown",
      reason: "persistentvolumes is forbidden",
    }),
  )
  expect(denied.now()?.details).toBeNull()
  expect(denied.now()?.storageClass.state).toBe("found")
  const count = () =>
    denied.readObject.mock.calls.filter(([, { name }]) => name === "pv1").length
  const before = count()
  denied.update({ live: false })
  denied.update({ live: true })
  expect(count()).toBe(before)
})

it("reads PVCs of the same template only for a PVC created from a StatefulSet template", async () => {
  const view = setup({}, usedBy({ workloads: [db] }))
  await waitFor(() =>
    expect(view.now()?.siblings?.claims?.map(({ name }) => name)).toEqual([
      "data-db-0",
      "data-db-1",
    ]),
  )
  expect(view.readObjects).toHaveBeenCalledTimes(1)
  // The row of the opened object follows the current object even without re-reading the list.
  view.update({
    object: {
      ...claim,
      spec: { ...claim.spec, resources: { requests: { storage: "20Gi" } } },
    },
  })
  expect(
    view.now()?.siblings?.claims?.map(({ requested }) => requested),
  ).toEqual(["20Gi", "10Gi"])
  // When the template could not be looked up, keeps that reason.
  const gap = setup(
    {},
    usedBy({ statefulSetsNote: "Could not read StatefulSets: forbidden" }),
  )
  expect(gap.now()).toMatchObject({
    template: null,
    templateGap: "Could not read StatefulSets: forbidden",
  })
})

it("reads snapshots on open, every 10s only while some are undecided, every 60s after errors, and after creating", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const view = setup({ kinds: [SNAPSHOT_KIND] })
  const snapshot = (status: object) => ({
    metadata: {
      name: "s1",
      uid: "s1",
      creationTimestamp: new Date().toISOString(),
    },
    spec: { source: { persistentVolumeClaimName: "data-db-0" } },
    status,
  })
  await waitFor(() => expect(view.now()?.snapshots?.lines).toEqual([]))
  expect(view.readObjects).toHaveBeenCalledTimes(1)
  await act(async () => vi.advanceTimersByTimeAsync(30_000))
  expect(view.readObjects).toHaveBeenCalledTimes(1)

  view.state.snapshots = table([snapshot({})])
  view.update({ created: [{ target: null, snapshot: "" }] })
  await waitFor(() =>
    expect(view.now()?.snapshots?.lines).toMatchObject([
      { name: "s1", ready: null },
    ]),
  )
  expect(view.readObjects).toHaveBeenCalledTimes(2)
  view.state.snapshots = table([
    snapshot({ readyToUse: false, error: { message: "busy" } }),
  ])
  await act(async () => vi.advanceTimersByTimeAsync(10_500))
  expect(view.now()?.snapshots?.lines).toMatchObject([{ error: "busy" }])
  expect(view.readObjects).toHaveBeenCalledTimes(3)
  view.state.snapshots = table([snapshot({ readyToUse: true })])
  await act(async () => vi.advanceTimersByTimeAsync(30_000))
  expect(view.readObjects).toHaveBeenCalledTimes(3)
  await act(async () => vi.advanceTimersByTimeAsync(31_000))
  expect(view.now()?.snapshots?.lines).toMatchObject([{ ready: true }])
  expect(view.readObjects).toHaveBeenCalledTimes(4)
  await act(async () => vi.advanceTimersByTimeAsync(90_000))
  expect(view.readObjects).toHaveBeenCalledTimes(4)
})

it("stops reading a snapshot that reports nothing 10 minutes after its last change, and Refresh waits again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const view = setup({ kinds: [SNAPSHOT_KIND] })
  // The cluster's clock is far behind.
  const snapshot = {
    metadata: {
      name: "s1",
      uid: "s1",
      creationTimestamp: "2020-01-01T00:00:00Z",
    },
    spec: { source: { persistentVolumeClaimName: "data-db-0" } },
  }
  view.readObjects.mockImplementation(async () => ({
    ...table([snapshot]),
    readAt: Date.now(),
  }))
  const count = () => view.readObjects.mock.calls.length
  // The next is scheduled after re-rendering, so advances little by little.
  const pass = async (minutes: number) => {
    for (let at = 0; at < minutes * 6; at += 1)
      await act(async () => vi.advanceTimersByTimeAsync(10_000))
  }
  view.update({ created: [{ target: null, snapshot: "" }] })
  await waitFor(() => expect(view.now()?.snapshots?.lines).toHaveLength(1))
  await pass(5)
  expect(count()).toBeGreaterThan(20)
  await pass(6)
  const stopped = count()
  await pass(10)
  expect(count()).toBe(stopped)
  act(() => view.now()?.refresh())
  await pass(1)
  expect(count()).toBeGreaterThan(stopped + 3)
})

it("reports unreadable snapshots and an unreadable API group separately from their absence", async () => {
  const denied = setup({ kinds: [SNAPSHOT_KIND] })
  denied.state.snapshots = refused(403, "volumesnapshots is forbidden")
  act(() => denied.now()?.refresh())
  await waitFor(() =>
    expect(denied.now()?.snapshots).toMatchObject({
      note: "Could not read VolumeSnapshots: volumesnapshots is forbidden",
    }),
  )
  const failed = setup({
    kindList: {
      unread: false,
      error: "",
      failed: [
        { groupVersion: "snapshot.storage.k8s.io/v1", reason: "timed out" },
      ],
    },
  })
  expect(failed.now()?.snapshots).toMatchObject({
    kind: null,
    lines: null,
    note: "Could not read the VolumeSnapshot API: timed out",
  })
})

it("shows a reason if the whole kind list is unreadable, and nothing for uninstalled kinds or before reading", () => {
  const list = (unread: boolean, error: string) =>
    setup({ kindList: { unread, error, failed: [] } }).now()?.snapshots
  expect(list(true, "timed out")?.note).toBe(
    "Could not read the VolumeSnapshot API: timed out",
  )
  expect(list(true, "")).toBeNull()
  expect(list(false, "")).toBeNull()
})

it("restore opens the PVC New with the body and shows the created PVC in the section", async () => {
  const view = setup({ kinds: [SNAPSHOT_KIND] })
  view.state.snapshots = table([
    {
      metadata: { name: "s1", creationTimestamp: "2026-12-01T00:00:00Z" },
      spec: { source: { persistentVolumeClaimName: "data-db-0" } },
      status: { readyToUse: true, restoreSize: "10Gi" },
    },
  ])
  act(() => view.now()?.refresh())
  await waitFor(() => expect(view.now()?.snapshots?.lines).toHaveLength(1))
  const snapshots = view.now()?.snapshots
  if (snapshots?.lines) snapshots.restore(snapshots.lines[0])
  expect(view.openTool).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: "create",
      resource: PERSISTENT_VOLUME_CLAIM_KIND,
      start: expect.objectContaining({
        manifest: expect.objectContaining({
          metadata: { name: "data-db-0-restore", namespace: "shop" },
        }),
      }),
    }),
  )
  const made = (name: string, snapshot: string, namespace = "shop") => ({
    target: { kind: PERSISTENT_VOLUME_CLAIM_KIND, namespace, name },
    snapshot,
  })
  view.update({
    created: [made("r1", "s1"), made("r2", "s9"), made("r3", "s1", "x")],
  })
  await waitFor(() =>
    expect(view.now()?.snapshots?.restored.map(({ name }) => name)).toEqual([
      "r1",
    ]),
  )
})

it("adds one new Warning event only while Pending", () => {
  const events = {
    columns: ["Last Seen", "Type", "Reason", "Object", "Message"],
    rows: [
      ["9m", "Warning", "ProvisioningFailed", "x", "old"],
      ["1m", "Warning", "ProvisioningFailed", "x", "quota exceeded"],
      ["5s", "Normal", "Provisioning", "x", "started"],
    ].map((cells, at) => ({
      key: String(at),
      name: "",
      namespace: null,
      cells,
    })),
    truncated: false,
  }
  const pending = { ...claim, status: { phase: "Pending" } }
  const view = setup({ events, object: pending } as Partial<DetailContext>)
  expect(view.now()?.warning).toMatchObject({ message: "quota exceeded" })
  view.update({ object: claim })
  expect(view.now()?.warning).toBeNull()
})
