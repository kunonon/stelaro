import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import { useWorkload } from "@/adapter/in/hooks/useWorkload"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(async () => {
  cleanup()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

const template = (image: string) => ({
  metadata: { labels: { app: "web" } },
  spec: { containers: [{ name: "app", image }] },
})
const objectOf = (
  kind: string,
  image: string,
  generation: number,
  status: object = {},
) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { uid: "w1", namespace: "shop", generation },
  spec: {
    replicas: 3,
    selector: { matchLabels: { app: "web" } },
    template: template(image),
  },
  status: {
    observedGeneration: generation,
    replicas: 3,
    updatedReplicas: 3,
    availableReplicas: 3,
    desiredNumberScheduled: 3,
    currentNumberScheduled: 3,
    updatedNumberScheduled: 3,
    numberAvailable: 3,
    ...status,
  },
})
const tableOf = (rows: { name: string; object: object }[]): ResourceTable => ({
  columns: ["Status", "Ready"],
  truncated: false,
  rows: rows.map(({ name, object }) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["Running", "1/1"],
    object,
  })),
})
const replicaSet = (uid: string, number: number, image: string) => ({
  name: uid,
  object: {
    metadata: {
      uid,
      ownerReferences: [{ controller: true, uid: "w1" }],
      annotations: { "deployment.kubernetes.io/revision": String(number) },
    },
    spec: { template: template(image) },
  },
})
const controllerRevision = (hash: string, revision: number) => ({
  name: `web-${hash}`,
  object: {
    metadata: {
      labels: { "controller-revision-hash": hash },
      ownerReferences: [{ controller: true, uid: "w1" }],
    },
    revision,
  },
})
const pod = (name: string, owner: string, hash = "") => ({
  name,
  object: {
    metadata: {
      labels: { "controller-revision-hash": hash },
      ownerReferences: [
        {
          controller: true,
          kind: hash ? "DaemonSet" : "ReplicaSet",
          uid: owner,
        },
      ],
    },
  },
})

type Outcome = ReadOutcome<{ table: ResourceTable }>
const read = (table: ResourceTable): Outcome => ({
  kind: "read",
  readAt: 0,
  table,
})
const refused = (code: number): Outcome => ({
  kind: "refused",
  code,
  error: `code ${code}`,
  retryable: code >= 500,
})

// A fake API whose answers per kind can be changed later.
function setup(object: object, pods: ResourceTable) {
  const answers: Record<string, Outcome> = {
    replicasets: read(tableOf([])),
    controllerrevisions: read(tableOf([])),
    pods: read(tableOf([])),
    events: read(tableOf([])),
  }
  const readObjects = vi.fn(
    async (_id: string, kind: ResourceKind, _options: object) => {
      return answers[kind.plural]
    },
  )
  const listApiResources = vi.fn(
    async (): Promise<unknown[] | null> => [{ name: "pods" }],
  )
  const closed = new Set<string>()
  const context = (change: Partial<DetailContext> = {}) =>
    ({
      api: { readObjects, listApiResources },
      connectionId: "c1",
      target: {
        kind: { kind: (object as { kind: string }).kind },
        namespace: "shop",
        name: "web",
      },
      object,
      podTable: pods,
      live: true,
      reconnects: 0,
      isOpen: (id: string) => !closed.has(id),
      brief: (reason: string) => reason,
      ...change,
    }) as unknown as DetailContext
  const count = (plural: string) =>
    readObjects.mock.calls.filter(([, kind]) => kind.plural === plural).length
  return { answers, readObjects, listApiResources, closed, context, count }
}
const run = (context: DetailContext, mode: RefreshMode = "auto") =>
  renderHook((props: DetailContext) => useWorkload(props), {
    initialProps: context,
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(RefreshModeContext.Provider, { value: mode }, children),
  })
// Re-renders happen together at the end of act, so advance one second at a time so that the next
// schedule is created.
const wait = async (ms = 0) => {
  await act(() => vi.advanceTimersByTimeAsync(0))
  for (let passed = 0; passed < ms; passed += 1000)
    await act(() => vi.advanceTimersByTimeAsync(1000))
}
const newLabels = (value: ReturnType<typeof useWorkload>) =>
  value?.rollout?.rows?.filter(({ isNew }) => isNew).map(({ label }) => label)

it("reads ReplicaSets only once while settled, and every 10 seconds only during an update", async () => {
  const pods = tableOf([pod("a", "rs-1")])
  const { answers, context, count } = setup(
    objectOf("Deployment", "web:1", 1),
    pods,
  )
  answers.replicasets = read(tableOf([replicaSet("rs-1", 1, "web:1")]))
  const { result, rerender } = run(context())
  await wait()
  expect(newLabels(result.current)).toEqual(["1"])
  expect(result.current?.podsTitle).toBe("Pods of this Deployment")
  await wait(60_000)
  expect(count("replicasets")).toBe(1)

  const updating = objectOf("Deployment", "web:1", 1, { updatedReplicas: 1 })
  rerender(context({ object: updating }))
  await wait()
  const before = count("replicasets")
  await wait(31_000)
  expect(count("replicasets")).toBe(before + 3)
  // Do not read while hidden.
  rerender(context({ object: updating, live: false }))
  await wait(60_000)
  expect(count("replicasets")).toBe(before + 3)
})

it("reads the revision list while Logs is shown even if every section that uses revisions is closed", async () => {
  const { answers, closed, context, count } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  answers.replicasets = read(tableOf([replicaSet("rs-1", 1, "web:1")]))
  for (const id of ["why", "rollout", "pods", "details", "reports"])
    closed.add(id)
  const { result, rerender } = run(context())
  await wait()
  expect(count("replicasets")).toBe(0)

  rerender(context({ live: false, tab: "logs", visible: true }))
  await wait()
  expect(count("replicasets")).toBe(1)
  expect(result.current?.newest).toBe("rs-1")
})

it("does not re-read on an interval in Revisions even mid-update, only when the body advances or on request", async () => {
  const updating = objectOf("Deployment", "web:1", 1, { updatedReplicas: 1 })
  const { answers, closed, context, count } = setup(
    updating,
    tableOf([pod("a", "rs-1"), pod("b", "rs-1")]),
  )
  for (const id of ["why", "rollout", "pods", "details"]) closed.add(id)
  answers.replicasets = read(
    tableOf([replicaSet("rs-1", 1, "web:1"), replicaSet("rs-0", 0, "web:0")]),
  )
  const revisions = { live: false, tab: "revisions" as const, visible: true }
  const { result, rerender } = run(context(revisions))
  await wait(60_000)
  expect(count("replicasets")).toBe(1)
  const history = result.current?.history
  expect(history).toMatchObject({ newest: "rs-1", note: "", read: true })
  expect(history?.counts?.get("rs-1")).toBe(2)
  expect(history?.counts?.has("rs-0")).toBe(false)
  // The template to compare is the value exactly as returned.
  expect(history?.owned[0].template).toEqual(template("web:1"))

  act(() => result.current?.refreshRevisions())
  await wait()
  expect(count("replicasets")).toBe(2)
  // The body after rolling back. The controller makes the restored revision number the latest.
  answers.replicasets = read(
    tableOf([replicaSet("rs-1", 1, "web:1"), replicaSet("rs-0", 2, "web:0")]),
  )
  const next = objectOf("Deployment", "web:0", 2)
  rerender(context({ ...revisions, object: next }))
  await wait(60_000)
  expect(count("replicasets")).toBe(3)
  expect(result.current?.history?.newest).toBe("rs-0")
})

it("passes to Revisions the reason the current revision cannot be determined and the uncountable Pods", async () => {
  const { answers, context } = setup(
    objectOf("DaemonSet", "web:1", 2, { observedGeneration: 1 }),
    { ...tableOf([pod("a", "w1", "h1")]), truncated: true },
  )
  answers.controllerrevisions = read(tableOf([controllerRevision("h1", 1)]))
  const { result } = run(
    context({ live: false, tab: "revisions", visible: true }),
  )
  await wait()
  expect(result.current?.history).toMatchObject({
    newest: null,
    counts: null,
    note: "The controller has not processed the latest change yet, so the current revision can't be determined.",
  })
})

it("reads the revision list with only Reports open, and returns the current ReplicaSet name", async () => {
  const { answers, closed, context } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  answers.replicasets = read(tableOf([replicaSet("rs-1", 1, "web:1")]))
  for (const id of ["why", "rollout", "pods"]) closed.add(id)
  const { result } = run(context())
  await wait()
  expect(result.current?.current).toMatchObject({ uid: "rs-1" })
  expect(result.current?.current?.name).toBeTruthy()
  expect(result.current?.currentPending).toBe(false)
})

it("re-reads the list before judging even when a Deployment that cannot create Pods stalls without the in-between state being seen", async () => {
  const { answers, context, count, readObjects } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  const old = replicaSet("rs-1", 1, "web:1")
  answers.replicasets = read(tableOf([old]))
  const { result, rerender } = run(context())
  await wait()

  let finish = (_: Outcome) => {}
  readObjects.mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve)),
  )
  rerender(
    context({
      object: objectOf("Deployment", "web:2", 2, {
        updatedReplicas: 0,
        conditions: [{ type: "ReplicaFailure", status: "True" }],
      }),
    }),
  )
  await wait()
  // Until the re-read finishes, do not write that it has not been created yet.
  expect(result.current?.rollout).toMatchObject({
    status: { phase: "stalled" },
    note: "",
    pending: true,
  })
  finish(read(tableOf([old, replicaSet("rs-2", 2, "web:2")])))
  await wait()
  expect(newLabels(result.current)).toEqual(["2"])
  expect(result.current?.rollout).toMatchObject({ note: "", pending: false })
  await wait(60_000)
  expect(count("replicasets")).toBe(2)
})

it("does not mark the old revision until re-reading after an OnDelete DaemonSet template changes", async () => {
  const { answers, context, count } = setup(
    objectOf("DaemonSet", "web:1", 1),
    tableOf([pod("a", "w1", "aaa")]),
  )
  answers.controllerrevisions = read(tableOf([controllerRevision("aaa", 1)]))
  const { result, rerender } = run(context())
  await wait()
  expect(newLabels(result.current)).toEqual(["1"])

  answers.controllerrevisions = read(
    tableOf([controllerRevision("aaa", 1), controllerRevision("bbb", 2)]),
  )
  const held = objectOf("DaemonSet", "web:2", 2, { updatedNumberScheduled: 0 })
  rerender(context({ object: held }))
  expect(newLabels(result.current)).toEqual([])
  await wait()
  expect(newLabels(result.current)).toEqual(["2"])
  expect(result.current?.pods?.pods[0].isNew).toBe(false)
  expect(count("controllerrevisions")).toBe(2)
})

it("re-reads even for a DaemonSet update that finished in under 10 seconds", async () => {
  const { answers, context } = setup(
    objectOf("DaemonSet", "web:1", 1),
    tableOf([pod("a", "w1", "aaa")]),
  )
  answers.controllerrevisions = read(tableOf([controllerRevision("aaa", 1)]))
  const { result, rerender } = run(context())
  await wait()
  answers.controllerrevisions = read(
    tableOf([controllerRevision("aaa", 1), controllerRevision("bbb", 2)]),
  )
  rerender(
    context({
      object: objectOf("DaemonSet", "web:2", 2),
      podTable: tableOf([pod("b", "w1", "bbb")]),
    }),
  )
  await wait()
  expect(result.current?.rollout?.status.phase).toBe("done")
  expect(newLabels(result.current)).toEqual(["2"])
})

it("keeps new ReplicaSet Pods that arrive first in the table, and re-reads only once", async () => {
  const { answers, context, count } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  answers.replicasets = read(tableOf([replicaSet("rs-1", 1, "web:1")]))
  const { result, rerender } = run(context())
  await wait()
  const podTable = tableOf([pod("a", "rs-1"), pod("b", "rs-9")])
  rerender(context({ podTable }))
  expect(result.current?.pods?.pods).toHaveLength(2)
  await wait()
  expect(count("replicasets")).toBe(2)
  // If re-reading still does not tell, show the count and do not repeat.
  expect(result.current?.pods?.unresolved).toBe(1)
  rerender(context({ podTable: tableOf([pod("a", "rs-1"), pod("b", "rs-9")]) }))
  await wait(60_000)
  expect(count("replicasets")).toBe(2)
})

it("keeps reason, verdict and Pods when ReplicaSet is rejected, adds no requests, rereads on Refresh and Reconnect", async () => {
  const { answers, context, count } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  answers.replicasets = refused(403)
  const { result, rerender } = run(context())
  await wait()
  expect(result.current).toMatchObject({
    podsTitle: "Pods matching the selector",
    rollout: {
      status: { phase: "done" },
      error: "code 403",
      grouped: false,
      pending: false,
    },
  })
  expect(result.current?.pods?.pods).toHaveLength(1)
  const next = {
    object: objectOf("Deployment", "web:2", 2, { updatedReplicas: 1 }),
    podTable: tableOf([pod("b", "rs-2")]),
  }
  rerender(context(next))
  await wait(60_000)
  expect(count("replicasets")).toBe(1)

  act(() => result.current?.refresh())
  await wait()
  expect(count("replicasets")).toBe(2)
  rerender(context({ ...next, reconnects: 1 }))
  await wait()
  expect(count("replicasets")).toBe(3)
})

it("retries every 10 seconds when re-reading the list fails temporarily", async () => {
  const { answers, context } = setup(
    objectOf("DaemonSet", "web:1", 1),
    tableOf([]),
  )
  answers.controllerrevisions = read(tableOf([controllerRevision("aaa", 1)]))
  const { result, rerender } = run(context())
  await wait()
  answers.controllerrevisions = refused(503)
  rerender(context({ object: objectOf("DaemonSet", "web:2", 2) }))
  await wait()
  expect(newLabels(result.current)).toEqual([])
  answers.controllerrevisions = read(tableOf([controllerRevision("bbb", 2)]))
  await wait(11_000)
  expect(newLabels(result.current)).toEqual(["2"])
})

it("checks the usage API exists only once, and reads every 15 seconds only while the Pods section is open", async () => {
  const { answers, context, count, closed, listApiResources } = setup(
    objectOf("StatefulSet", "web:1", 1),
    tableOf([pod("a", "w1", "aaa")]),
  )
  answers.pods = read(
    tableOf([
      {
        name: "a",
        object: {
          containers: [{ name: "app", usage: { cpu: "1m", memory: "8Mi" } }],
        },
      },
    ]),
  )
  const { result, rerender } = run(context())
  await wait()
  expect(result.current?.pods?.usages?.get("a")?.cell.text).toBe("8Mi")
  await wait(31_000)
  expect(count("pods")).toBe(3)
  expect(listApiResources).toHaveBeenCalledTimes(1)
  closed.add("pods")
  rerender(context())
  await wait(60_000)
  expect(count("pods")).toBe(3)
})

it("shows the reason without trying to read when there is no usage API", async () => {
  const { context, count, listApiResources } = setup(
    objectOf("StatefulSet", "web:1", 1),
    tableOf([pod("a", "w1", "aaa")]),
  )
  listApiResources.mockResolvedValue(null)
  const { result } = run(context())
  await wait()
  expect(result.current?.pods?.usageError).toContain(
    "does not serve metrics.k8s.io/v1beta1",
  )
  expect(count("pods")).toBe(0)
})

it("reads events of rejected creation every 30 seconds only while replicas are short", async () => {
  const short = objectOf("StatefulSet", "web:1", 1, { replicas: 1 })
  const { answers, context, count, readObjects } = setup(short, tableOf([]))
  answers.events = read(
    tableOf([
      {
        name: "e",
        object: {
          message: "exceeded quota",
          lastTimestamp: new Date().toISOString(),
        },
      },
    ]),
  )
  const { result, rerender } = run(context())
  await wait()
  expect(result.current?.trouble?.trouble.reasons[0].message).toBe(
    "exceeded quota",
  )
  expect(
    readObjects.mock.calls.find(([, kind]) => kind.plural === "events")?.[2],
  ).toMatchObject({
    namespace: "shop",
    fieldSelector: "involvedObject.uid=w1,reason=FailedCreate",
  })
  await wait(31_000)
  expect(count("events")).toBe(2)
  rerender(context({ object: objectOf("StatefulSet", "web:1", 1) }))
  await wait(60_000)
  expect(count("events")).toBe(2)
  expect(result.current?.trouble).toBeNull()
})

it("re-reads the revision list each time the body mark returns to the previous value, even when Paused", async () => {
  const states = [3, 2].map((numberAvailable) =>
    objectOf("DaemonSet", "web:1", 1, { numberAvailable }),
  )
  const { answers, context, count } = setup(
    states[0],
    tableOf([pod("a", "w1", "aaa")]),
  )
  answers.controllerrevisions = read(tableOf([controllerRevision("aaa", 1)]))
  const { result, rerender } = run(context(), "paused")
  await wait()
  for (let turn = 1; turn <= 6; turn++) {
    rerender(context({ object: states[turn % 2] }))
    await wait(1000)
    expect(count("controllerrevisions")).toBe(turn + 1)
    expect(result.current?.rollout?.pending).toBe(false)
    expect(newLabels(result.current)).toEqual(["1"])
  }
})

it("reads and reports rejection events for the rest even for a Job that created one Pod", async () => {
  const job = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { uid: "w1", namespace: "shop" },
    spec: {
      parallelism: 3,
      completions: 3,
      selector: { matchLabels: { app: "web" } },
      template: template("web:1"),
    },
    status: { startTime: new Date().toISOString(), active: 1 },
  }
  const { answers, closed, context } = setup(job, tableOf([pod("a", "w1")]))
  // Even if the reason section was closed for a previously viewed target, show the heading and
  // summary.
  closed.add("why")
  const { result, rerender } = run(context())
  await wait(40_000)
  expect(result.current?.trouble).toBeNull()
  answers.events = read(
    tableOf([
      {
        name: "e",
        object: {
          message: "exceeded quota",
          lastTimestamp: new Date().toISOString(),
        },
      },
    ]),
  )
  rerender(context({ reconnects: 1 }))
  await wait()
  expect(result.current?.trouble?.trouble).toMatchObject({
    shortage: { desired: 3, created: 1 },
    reasons: [{ message: "exceeded quota" }],
  })
})

it("reports a shortage without a reason after it has lasted for a while", async () => {
  const { context } = setup(
    objectOf("StatefulSet", "web:1", 1, { replicas: 1 }),
    tableOf([]),
  )
  const { result } = run(context())
  await wait(15_000)
  expect(result.current?.trouble).toBeNull()
  await wait(10_000)
  expect(result.current?.trouble?.trouble.noReason).toBe(true)
})

it("reads nothing for kinds without Pods", async () => {
  const { context, readObjects } = setup(
    { apiVersion: "v1", kind: "ConfigMap", metadata: { uid: "w1" } },
    tableOf([]),
  )
  const { result } = run(context())
  await wait(60_000)
  expect(result.current).toBeNull()
  expect(readObjects).not.toHaveBeenCalled()
})

it("does not read creation events not shown in Logs, and stops reading the revision list of a gone object", async () => {
  const updating = objectOf("StatefulSet", "web:1", 1, {
    replicas: 1,
    updatedReplicas: 1,
  })
  const { context, count } = setup(updating, tableOf([]))
  const logs = { live: false, tab: "logs", visible: true } as const
  const { rerender } = run(context(logs))
  await wait(31_000)
  expect(count("events")).toBe(0)
  const before = count("controllerrevisions")
  expect(before).toBeGreaterThan(1)
  rerender(context({ ...logs, lost: true }))
  await wait(31_000)
  expect(count("controllerrevisions")).toBe(before)
  // While watching a save, read to determine the reason.
  rerender(context({ ...logs, watching: true }))
  await wait()
  expect(count("events")).toBe(1)
})

it("shows no update verdict or reason once known to be gone, and writes that the Pod table is stale", async () => {
  const { context } = setup(
    objectOf("StatefulSet", "web:1", 1, { replicas: 1, updatedReplicas: 0 }),
    tableOf([pod("a", "w1", "aaa")]),
  )
  const { result, rerender } = run(context())
  await wait()
  expect(result.current?.rollout).not.toBeNull()
  rerender(context({ live: false, lost: true }))
  await wait()
  expect(result.current?.rollout).toBeNull()
  expect(result.current?.trouble).toBeNull()
  expect(JSON.stringify(result.current?.pods)).toContain("No longer updated.")
})

it("reads ReplicaSets only once to determine the owner even when Run command is opened without the overview", async () => {
  const { answers, context, count, closed } = setup(
    objectOf("Deployment", "web:1", 1, { updatedReplicas: 1 }),
    tableOf([pod("a", "rs-1")]),
  )
  for (const id of ["why", "rollout", "pods", "details", "reports"])
    closed.add(id)
  answers.replicasets = read(tableOf([replicaSet("rs-1", 1, "web:1")]))
  const hidden = { live: false, active: true, tab: "yaml" as const }
  const { result, rerender } = run(context(hidden))
  await wait()
  expect(count("replicasets")).toBe(0)
  rerender(context({ ...hidden, open: "run" }))
  expect(result.current?.pods).toMatchObject({ checking: true })
  await wait(30_000)
  expect(count("replicasets")).toBe(1)
  expect(result.current?.pods).toMatchObject({
    checking: false,
    pods: [{ owned: true }],
  })
})

it("stops checking when ReplicaSets cannot be read", async () => {
  const { answers, context } = setup(
    objectOf("Deployment", "web:1", 1),
    tableOf([pod("a", "rs-1")]),
  )
  answers.replicasets = refused(403)
  const { result } = run(
    context({ live: false, active: true, tab: "yaml", open: "run" }),
  )
  expect(result.current?.pods).toMatchObject({ checking: true })
  await wait()
  expect(result.current?.pods).toMatchObject({
    checking: false,
    pods: [{ owned: false }],
  })
})
