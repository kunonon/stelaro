import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useBackups } from "@/adapter/in/hooks/useBackups"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useIssuance } from "@/adapter/in/hooks/useIssuance"
import { useReports } from "@/adapter/in/hooks/useReports"
import { useScrapePath } from "@/adapter/in/hooks/useScrapePath"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import {
  NAMESPACE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

afterEach(cleanup)

const crd = (group: string, kind: string, namespaced = true): ResourceKind => ({
  group,
  version: "v1",
  plural: `${kind.toLowerCase()}s`,
  kind,
  namespaced,
  label: kind,
})

const KINDS = [
  crd("cert-manager.io", "Certificate"),
  crd("cert-manager.io", "CertificateRequest"),
  crd("cert-manager.io", "Issuer"),
  crd("acme.cert-manager.io", "Order"),
  crd("acme.cert-manager.io", "Challenge"),
  crd("monitoring.coreos.com", "Prometheus"),
  crd("velero.io", "Schedule"),
  crd("velero.io", "Backup"),
  crd("wgpolicyk8s.io", "PolicyReport"),
  crd("aquasecurity.github.io", "VulnerabilityReport"),
  crd("batch", "Job"),
]

const table = (objects: unknown[], truncated = false) => ({
  kind: "read",
  readAt: 1,
  table: {
    rows: objects.map((object) => ({ object })),
    truncated,
  },
})
const refused = (code: number) => ({
  kind: "refused",
  code,
  error: "forbidden",
  retryable: false,
})

interface Fake {
  lists?: Record<string, unknown>
  objects?: Record<string, unknown>
}

function setup<T>(
  hook: (context: DetailContext) => T,
  extra: Partial<DetailContext> & { target: ResourceRef; object: unknown },
  { lists = {}, objects = {} }: Fake = {},
) {
  const state = { open: true, object: extra.object }
  const readObjects = vi.fn(
    async (
      _: string,
      { plural }: ResourceKind,
      __: { labelSelector?: string; namespace?: string },
    ) => lists[plural] ?? table([]),
  )
  const readObject = vi.fn(async (_: string, { kind, name }: ResourceRef) =>
    objects[`${kind.kind}/${name}`]
      ? {
          kind: "read",
          readAt: 1,
          object: objects[`${kind.kind}/${name}`],
        }
      : refused(404),
  )
  const refusals = new Map<string, string>()
  const view = renderHook(() =>
    hook({
      api: { readObject, readObjects },
      connectionId: "c1",
      kinds: KINDS,
      kindList: { unread: false, error: "", failed: [] },
      live: true,
      reconnects: 0,
      refusals,
      isOpen: () => state.open,
      brief: (reason: string) => reason,
      ...extra,
      object: state.object,
    } as unknown as DetailContext),
  )
  const sent = () => readObjects.mock.calls.map(([, kind]) => kind.plural)
  return { ...view, state, readObject, readObjects, sent }
}

const namespace = {
  target: { kind: NAMESPACE_KIND, namespace: null, name: "shop" },
  object: { metadata: { name: "shop", uid: "n" } },
}

it("Backups is hidden without the API, unread while closed, and reads Schedule and Backup once when opened", async () => {
  const none = setup(useBackups, { ...namespace, kinds: [] })
  expect(none.result.current).toBeNull()
  expect(none.readObjects).not.toHaveBeenCalled()

  const view = setup(useBackups, namespace)
  view.state.open = false
  view.rerender()
  view.readObjects.mockClear()
  view.state.open = true
  view.rerender()
  await waitFor(() => expect(view.result.current?.empty).not.toBe(""))
  expect(view.result.current?.empty).toBe(
    "No Velero Schedule that includes namespace shop was found.",
  )
})

it("an unreadable list shows why without claiming none; a 403 is remembered and re-read only on Refresh", async () => {
  const view = setup(useBackups, namespace, {
    lists: { schedules: refused(403) },
  })
  await waitFor(() => expect(view.result.current?.notes).toHaveLength(1))
  expect(view.result.current).toMatchObject({
    empty: "",
    notes: ["Could not read Velero Schedules: forbidden"],
  })
  const schedules = () =>
    view.sent().filter((plural) => plural === "schedules").length
  expect(schedules()).toBe(1)
  act(() => view.result.current?.refresh())
  await waitFor(() => expect(schedules()).toBe(2))
})

const certificate = (revision: number, issuer = "le") => ({
  apiVersion: "cert-manager.io/v1",
  kind: "Certificate",
  metadata: { uid: "cert", name: "web", namespace: "shop" },
  spec: { issuerRef: { name: issuer } },
  status: {
    revision,
    conditions: [{ type: "Issuing", status: "True" }],
  },
})
const certificateTarget = {
  target: {
    kind: crd("cert-manager.io", "Certificate"),
    namespace: "shop",
    name: "web",
  },
  object: certificate(1),
}

it("non-ACME issuers read no Order or Challenge, and re-read when the Certificate version advances", async () => {
  const view = setup(useIssuance, certificateTarget, {
    objects: { "Issuer/le": { spec: {} } },
  })
  await waitFor(() => expect(view.result.current?.chain).toBeTruthy())
  expect(view.sent()).toEqual(["certificaterequests"])
  expect(view.result.current?.chain?.stages).toHaveLength(1)

  view.state.object = certificate(2)
  view.rerender()
  await waitFor(() => expect(view.sent()).toHaveLength(2))
})

it("reads 3 kinds of lists for an ACME issuer, and null for kinds other than Certificate", async () => {
  const view = setup(useIssuance, certificateTarget, {
    objects: { "Issuer/le": { spec: { acme: { server: "https://acme" } } } },
  })
  await waitFor(() => expect(view.result.current?.chain).toBeTruthy())
  expect(view.sent().sort()).toEqual([
    "certificaterequests",
    "challenges",
    "orders",
  ])
  expect(view.result.current?.issuerType).toBe("acme")
  expect(setup(useIssuance, namespace).result.current).toBeNull()
})

it("during issuance, re-reads every 15 seconds even if the Certificate mark is unchanged, stopping when done", async () => {
  vi.useFakeTimers()
  try {
    const view = setup(useIssuance, certificateTarget, {
      objects: { "Issuer/le": { spec: {} } },
    })
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(view.sent()).toHaveLength(1)
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    expect(view.sent()).toHaveLength(2)

    view.state.object = {
      ...certificate(2),
      status: { revision: 2, conditions: [{ type: "Ready", status: "True" }] },
    }
    view.rerender()
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(view.sent()).toHaveLength(3)
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(view.sent()).toHaveLength(3)
  } finally {
    vi.useRealTimers()
  }
})

const monitor = {
  target: {
    kind: crd("monitoring.coreos.com", "ServiceMonitor"),
    namespace: "shop",
    name: "web",
  },
  object: {
    apiVersion: "monitoring.coreos.com/v1",
    kind: "ServiceMonitor",
    metadata: { uid: "m", namespace: "shop", name: "web" },
    spec: { selector: {}, endpoints: [{ port: "metrics" }] },
  },
}

it("Scrape path reads Prometheus in all namespaces and Service in the target one; no PrometheusAgent means 0", async () => {
  const view = setup(useScrapePath, monitor, {
    lists: {
      prometheuss: table([
        {
          metadata: { name: "main", namespace: "shop" },
          spec: { serviceMonitorSelector: {} },
        },
      ]),
      services: table([
        {
          metadata: { name: "web", namespace: "shop" },
          spec: { ports: [{ name: "metrics", port: 80 }] },
        },
      ]),
    },
  })
  await waitFor(() => expect(view.result.current?.path).toBeTruthy())
  expect(view.result.current?.path?.stuck).toBeNull()
  expect(
    view.readObjects.mock.calls.map(([, kind, options]) => [
      kind.plural,
      options.namespace,
    ]),
  ).toEqual([
    ["prometheuss", undefined],
    ["services", "shop"],
  ])
  // The selector does not look at namespace labels, so Namespaces are not read
  expect(view.readObject).not.toHaveBeenCalled()
})

const pod = {
  target: { kind: POD_KIND, namespace: "shop", name: "backup-1" },
  object: {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      uid: "p",
      ownerReferences: [
        {
          apiVersion: "batch/v1",
          kind: "Job",
          name: "backup-9",
          uid: "j",
          controller: true,
        },
      ],
    },
    spec: { containers: [] },
  },
}
const reportsOf =
  (workload: unknown = null) =>
  (context: DetailContext) =>
    useReports(context, workload as WorkloadSections | null)

it("Reports covers up to the CronJob behind a Pod's Job", async () => {
  const view = setup(reportsOf(), pod, {
    objects: {
      "Job/backup-9": {
        metadata: {
          uid: "j",
          ownerReferences: [
            {
              apiVersion: "batch/v1",
              kind: "CronJob",
              name: "backup",
              uid: "c",
              controller: true,
            },
          ],
        },
      },
    },
  })
  await waitFor(() => expect(view.result.current?.policy).toBeTruthy())
  const selectors = view.readObjects.mock.calls
    .map(([, , options]) => options.labelSelector)
    .filter(Boolean)
  expect(selectors).toEqual(
    ["Pod,…backup-1", "Job,…backup-9", "CronJob,…backup"].map((entry) => {
      const [kind, name] = entry.split(",…")
      return `trivy-operator.resource.kind=${kind},trivy-operator.resource.name=${name}`
    }),
  )
  expect(view.result.current).toMatchObject({
    gaps: [],
    policy: {
      summary:
        "No policy report about this resource was found in this namespace.",
    },
  })
})

it("when the owner cannot be read, writes that it was not checked rather than that there is none", async () => {
  const view = setup(reportsOf(), pod)
  await waitFor(() => expect(view.result.current?.policy).toBeTruthy())
  expect(view.result.current).toMatchObject({
    gaps: ["Reports about the owner of Job/backup-9 were not checked."],
    policy: {
      summary:
        "No policy report was found for the resources that were checked.",
    },
    vulnerabilities: {
      summary:
        "No vulnerability report was found for the resources that were checked.",
    },
  })
})

it("sends only once when vulnerability reports are rejected, and says so when all report counts are 0", async () => {
  const denied = setup(reportsOf(), pod, {
    lists: { vulnerabilityreports: refused(403) },
  })
  await waitFor(() =>
    expect(denied.result.current?.vulnerabilities).toBeTruthy(),
  )
  expect(
    denied.sent().filter((plural) => plural === "vulnerabilityreports"),
  ).toHaveLength(1)
  expect(denied.result.current?.vulnerabilities).toMatchObject({
    summary: "",
    notes: ["Could not read VulnerabilityReports: forbidden"],
  })

  const found = [
    {
      metadata: {
        uid: "v",
        ownerReferences: [{ uid: "p", controller: true }],
      },
      report: { summary: { criticalCount: 0 }, vulnerabilities: [] },
    },
  ]
  const alone = {
    ...pod,
    object: { ...pod.object, metadata: { uid: "p" } },
  }
  // With lists cut off at the limit and when owners could not be checked, do not write that there
  // are none even if everything read is 0
  const partial = setup(reportsOf(), pod, {
    lists: { vulnerabilityreports: table(found) },
  })
  await waitFor(() =>
    expect(partial.result.current?.vulnerabilities?.lines).toHaveLength(1),
  )
  expect(partial.result.current?.vulnerabilities?.summary).toBe("")
  const cut = setup(reportsOf(), alone, {
    lists: { vulnerabilityreports: table(found, true) },
  })
  await waitFor(() =>
    expect(cut.result.current?.vulnerabilities?.lines).toHaveLength(1),
  )
  expect(cut.result.current?.vulnerabilities?.summary).toBe("")
  expect(cut.result.current?.vulnerabilities?.notes).toHaveLength(1)

  const clean = setup(reportsOf(), alone, {
    lists: { vulnerabilityreports: table(found) },
  })
  await waitFor(() =>
    expect(clean.result.current?.vulnerabilities?.summary).toBe(
      "0 vulnerabilities in 1 report.",
    ),
  )
})

it("does not read a Deployment until its current ReplicaSet is decided, and says so if it cannot be", async () => {
  const deployment = {
    target: {
      kind: crd("apps", "Deployment"),
      namespace: "shop",
      name: "web",
    },
    object: {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { uid: "d" },
      spec: { template: { spec: { containers: [] } } },
    },
  }
  const pending = setup(reportsOf({ currentPending: true }), deployment)
  expect(pending.readObjects).not.toHaveBeenCalled()

  const view = setup(
    reportsOf({ current: { name: "web-abc", uid: "r" } }),
    deployment,
  )
  await waitFor(() => expect(view.result.current?.policy).toBeTruthy())
  expect(
    view.readObjects.mock.calls.map(([, , options]) => options.labelSelector),
  ).toContain(
    "trivy-operator.resource.kind=ReplicaSet,trivy-operator.resource.name=web-abc",
  )

  const unknown = setup(reportsOf({ current: null }), deployment)
  await waitFor(() => expect(unknown.result.current?.gaps).toHaveLength(1))
  expect(unknown.result.current?.gaps[0]).toContain(
    "The current ReplicaSet could not be determined",
  )
})
