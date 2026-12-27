import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useUsedBy } from "@/adapter/in/hooks/useUsedBy"
import {
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  SERVICE_ACCOUNT_KIND,
} from "@/domain/resource"

afterEach(cleanup)

const kindOf = (name: string) =>
  RESOURCE_KINDS.filter(({ kind }) => kind === name)[0]

const web = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web", uid: "u-web" },
  spec: {
    containers: [
      { name: "app", envFrom: [{ configMapRef: { name: "conf" } }] },
    ],
  },
  status: {
    containerStatuses: [
      {
        name: "app",
        state: { running: { startedAt: "2026-12-01T00:00:00Z" } },
      },
    ],
  },
}
const conf = {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: {
    name: "conf",
    namespace: "shop",
    uid: "u-conf",
    creationTimestamp: "2026-11-01T00:00:00Z",
    managedFields: [
      {
        manager: "kubectl",
        time: "2026-12-01T01:00:00Z",
        fieldsV1: { "f:data": {} },
      },
    ],
  },
  immutable: true,
}

function setup(
  kind: ResourceKind,
  name: string,
  object: object = { ...conf, kind: kind.kind },
  denied: string[] = [],
) {
  const state = { open: true, denied }
  const readObjects = vi.fn(
    async (_: string, { plural }: ResourceKind, _options: object) =>
      state.denied.includes(plural)
        ? {
            kind: "refused",
            code: 403,
            error: `${plural} is forbidden`,
            retryable: false,
          }
        : {
            kind: "read",
            readAt: 1,
            table: {
              columns: [],
              rows: plural === "pods" ? [{ key: "u-web", object: web }] : [],
              truncated: plural === "pods",
            },
          },
  )
  const refusals = new Map<string, string>()
  const target = { kind, namespace: "shop", name }
  const view = renderHook(
    (change: object) =>
      useUsedBy({
        api: { readObjects },
        connectionId: "c1",
        target,
        object,
        live: true,
        reconnects: 0,
        refusals,
        isOpen: () => state.open,
        brief: (reason: string) => reason,
        ...change,
      } as unknown as DetailContext),
    { initialProps: {} },
  )
  return { ...view, readObjects, state }
}

it("reads only the same namespace once and shows the Pods using it and that they started before the write", async () => {
  const view = setup(kindOf("ConfigMap"), "conf")
  await waitFor(() =>
    expect(view.result.current?.lines).toMatchObject([
      {
        label: "Pod/web",
        where: "envFrom",
        keys: "All keys",
        effect: "After Pod restart",
        freshness: [
          { text: "1 of 1 pod started before the last write", stale: true },
        ],
      },
    ]),
  )
  expect(
    view.readObjects.mock.calls.map(([, { plural }]) => plural).sort(),
  ).toEqual([
    "cronjobs",
    "daemonsets",
    "deployments",
    "jobs",
    "pods",
    "replicasets",
    "replicationcontrollers",
    "statefulsets",
  ])
  for (const [, , options] of view.readObjects.mock.calls)
    expect(options).toMatchObject({ namespace: "shop" })
  expect(view.result.current?.immutable).toBe(true)
  expect(view.result.current?.count).toBe(1)
  expect(view.result.current?.notes.slice(0, 2)).toEqual([
    "Checked in this namespace: Pods, workloads.",
    expect.stringContaining("Only the first 5,000 Pods"),
  ])
  // Re-reading the body in the background does not cause a re-read.
  await act(async () => view.rerender({ object: { ...conf } }))
  expect(view.readObjects).toHaveBeenCalledTimes(8)
})

it("also reads Ingress and ServiceAccount for a Secret, and keeps unreadable kinds with their reasons", async () => {
  const view = setup(kindOf("Secret"), "db", undefined, ["cronjobs"])
  await waitFor(() => expect(view.result.current?.lines).toEqual([]))
  expect(view.readObjects.mock.calls.map(([, { plural }]) => plural)).toEqual(
    expect.arrayContaining(["ingresses", "serviceaccounts"]),
  )
  expect(view.result.current?.empty).toBe(
    "No references found in what could be read.",
  )
  expect(view.result.current?.notes[0]).not.toMatch(/CronJobs|workloads/)
  expect(view.result.current?.notes).toEqual(
    expect.arrayContaining([
      "Not checked: CronJobs (forbidden)",
      "cronjobs is forbidden",
    ]),
  )
})

it("does not claim to have checked the whole namespace when a kind was cut off at the limit", async () => {
  const view = setup(kindOf("ConfigMap"), "unused")
  await waitFor(() => expect(view.result.current?.lines).toEqual([]))
  expect(view.result.current?.count).toBe(0)
  expect(view.result.current?.empty).toBe(
    "No references found in what could be read.",
  )
})

it("does not redo the startup comparison on a re-render where the body is unchanged", async () => {
  const view = setup(kindOf("ConfigMap"), "conf")
  await waitFor(() => expect(view.result.current?.lines).toHaveLength(1))
  const lines = view.result.current?.lines
  view.rerender({ brief: (reason: string) => reason })
  expect(view.result.current?.lines).toBe(lines)
})

it("sends again on Refresh after a 403 even for a ServiceAccount with no owner", async () => {
  const view = setup(SERVICE_ACCOUNT_KIND, "default", undefined, ["pods"])
  const count = () =>
    view.readObjects.mock.calls.filter(([, { plural }]) => plural === "pods")
      .length
  await waitFor(() => expect(view.result.current?.lines).toEqual([]))
  // For kinds that do not pass values, do not show when changes take effect or the startup time.
  expect(view.result.current?.hasValues).toBe(false)
  view.state.open = false
  await act(async () => view.rerender({}))
  view.state.open = true
  await act(async () => view.rerender({}))
  expect(count()).toBe(1)
  view.state.denied = []
  await act(async () => view.result.current?.refresh())
  expect(count()).toBe(2)
  await waitFor(() =>
    expect(view.result.current?.lines).toMatchObject([
      { label: "Pod/web", where: "default (not set)" },
    ]),
  )
})

it("does not read for other kinds or while closed", async () => {
  const view = setup(POD_KIND, "web")
  expect(view.result.current).toBeNull()
  expect(view.readObjects).not.toHaveBeenCalled()
  const hidden = setup(kindOf("ConfigMap"), "conf")
  hidden.readObjects.mockClear()
  hidden.state.open = false
  hidden.rerender({ connectionId: "c2" })
  expect(hidden.readObjects).not.toHaveBeenCalled()
})

it("reads for a PVC if Storage is open even with Used by closed, rereads on state change, and ignores Storage for other kinds", async () => {
  const claim = (phase: string, size = "10Gi") => ({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "data", namespace: "shop", uid: "u-data" },
    spec: { resources: { requests: { storage: size } } },
    status: { phase, capacity: { storage: "10Gi" } },
  })
  const isOpen = (id: string) => id === "storage"
  const view = setup(kindOf("PersistentVolumeClaim"), "data", claim("Pending"))
  view.rerender({ isOpen, object: claim("Pending") })
  await waitFor(() => expect(view.result.current?.pods).toHaveLength(1))
  const reads = () =>
    view.readObjects.mock.calls.filter(([, { plural }]) => plural === "pods")
      .length
  expect(reads()).toBe(1)
  view.rerender({ isOpen, object: claim("Pending") })
  expect(reads()).toBe(1)
  view.rerender({ isOpen, object: claim("Bound") })
  await waitFor(() => expect(reads()).toBe(2))
  // When the resize stage advances.
  view.rerender({ isOpen, object: claim("Bound", "20Gi") })
  await waitFor(() => expect(reads()).toBe(3))

  const other = setup(kindOf("ConfigMap"), "conf")
  const before = other.readObjects.mock.calls.length
  other.rerender({ isOpen })
  expect(other.readObjects.mock.calls.length).toBe(before)
})

it("passes along that StatefulSet could not be read, with the reason", async () => {
  const view = setup(kindOf("PersistentVolumeClaim"), "data", undefined, [
    "statefulsets",
  ])
  await waitFor(() =>
    expect(view.result.current?.statefulSetsNote).toBe(
      "Could not read StatefulSets: statefulsets is forbidden",
    ),
  )
  expect(view.result.current?.workloads).toEqual([])
})
