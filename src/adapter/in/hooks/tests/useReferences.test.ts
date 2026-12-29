import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  type ConnectedCluster,
  ConnectedTabsContext,
} from "@/adapter/in/hooks/useConnectedTabs"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useReferences } from "@/adapter/in/hooks/useReferences"
import type { WorkloadSections } from "@/adapter/in/hooks/useWorkload"
import { POD_KIND, RESOURCE_KINDS, type ResourceRef } from "@/domain/resource"
import { READ_ONLY } from "@/domain/write-access"

afterEach(cleanup)

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toISOString()
const wrote = (seconds: number) => ({
  creationTimestamp: at(0),
  managedFields: [
    { manager: "kubectl", time: at(seconds), fieldsV1: { "f:data": {} } },
  ],
})
const refused = (code: number, error: string) => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const key = (value: string) => ({
  configMapKeyRef: { name: "conf", key: value },
})
const SPEC = {
  serviceAccountName: "runner",
  containers: [
    {
      name: "app",
      env: [
        { name: "LEVEL", valueFrom: key("level") },
        {
          name: "PASS",
          valueFrom: { secretKeyRef: { name: "db", key: "password" } },
        },
      ],
    },
  ],
}
const pod = (change: object = {}) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web", namespace: "shop", uid: "u-web" },
  spec: SPEC,
  status: {
    phase: "Running",
    conditions: [{ type: "Ready", status: "True" }],
    containerStatuses: [
      { name: "app", state: { running: { startedAt: at(0) } } },
    ],
  },
  ...change,
})
const TABS: ConnectedCluster[] = [
  {
    id: "t1",
    name: "dev",
    access: READ_ONLY,
    connectionId: "c1",
    signIn: false,
  },
  {
    id: "t2",
    name: "prod",
    access: READ_ONLY,
    connectionId: "c2",
    signIn: false,
  },
]

function setup({
  object = pod() as unknown,
  open = ["references"],
  maps = {} as Record<string, unknown>,
  workload = null as WorkloadSections | null,
  kind = POD_KIND,
  rows = [] as unknown[],
} = {}) {
  // Looked up by connection ID and "Kind/name". Missing objects are 404.
  const found: Record<string, unknown> = {
    "c1 ConfigMap/conf": { metadata: wrote(60), data: { level: "debug" } },
    "c1 ServiceAccount/runner": {},
    ...maps,
  }
  const readObject = vi.fn(async (id: string, ref: ResourceRef) => {
    const object = found[`${id} ${ref.kind.kind}/${ref.name}`]
    if (object === "forbidden") return refused(403, "cannot get it")
    return object
      ? { kind: "read", readAt: 1, object }
      : refused(404, "not found")
  })
  const readSecret = vi.fn(async (_id: string, _ns: string, name: string) =>
    name === "gone"
      ? refused(404, "not found")
      : {
          kind: "read",
          readAt: 1,
          object: { metadata: wrote(0), data: { password: null } },
          registries: null,
        },
  )
  const readObjects = vi.fn(async () => ({
    kind: "read",
    readAt: 1,
    table: {
      columns: [],
      rows: rows.map((object, index) => ({ key: `p${index}`, object })),
      truncated: false,
    },
  }))
  const sections = new Set(open)
  const refusals = new Map<string, string>()
  const base = {
    api: { readObject, readSecret, readObjects },
    connectionId: "c1",
    target: { kind, namespace: "shop", name: "web" },
    object,
    live: true,
    reconnects: 0,
    refusals,
    isOpen: (id: string, initially?: boolean) =>
      sections.has(id) || !!initially,
    brief: (reason: string) => reason,
  }
  const view = renderHook(
    (props: { change: object; workload: WorkloadSections | null }) =>
      useReferences(
        { ...base, ...props.change } as unknown as DetailContext,
        props.workload,
      ),
    {
      initialProps: { change: {}, workload },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(ConnectedTabsContext, { value: TABS }, children),
    },
  )
  return {
    readObject,
    readSecret,
    readObjects,
    sections,
    references: () => view.result.current?.references,
    environment: () => view.result.current?.environment,
    refresh: () => act(async () => view.result.current?.refresh()),
    rerender: (change: object = {}, next = workload) =>
      act(async () => view.rerender({ change, workload: next })),
    statuses: () =>
      Object.fromEntries(
        (view.result.current?.references.lines ?? []).map(({ key, status }) => [
          key,
          status.text,
        ]),
      ),
    reads: () =>
      readObject.mock.calls.map(
        ([id, { kind, namespace, name }]) =>
          `${id} ${namespace ?? "-"} ${kind.kind}/${name}`,
      ),
  }
}

it("does not read while closed, and on opening reads each once except Secrets", async () => {
  const view = setup({ open: [] })
  expect(view.reads()).toEqual([])
  expect(view.references()?.summary).toBe("3, not checked")
  view.sections.add("references")
  await view.rerender()
  await waitFor(() =>
    expect(view.statuses()).toEqual({
      "ConfigMap/conf": "Found",
      "Secret/db": "Not checked",
      "ServiceAccount/runner": "Found",
    }),
  )
  expect(view.reads()).toEqual([
    "c1 shop ConfigMap/conf",
    "c1 shop ServiceAccount/runner",
  ])
  expect(view.readSecret).not.toHaveBeenCalled()
  expect(view.references()?.summary).toBe("3, Secrets not checked")
  // Re-reading the object in the background does not recheck if the references are the same.
  await view.rerender({ object: pod({ extra: 1 }) })
  expect(view.reads()).toHaveLength(2)
})

it("reads Secrets only when clicked, and does not re-read them on Refresh", async () => {
  const view = setup()
  await waitFor(() => expect(view.statuses()["ConfigMap/conf"]).toBe("Found"))
  await act(async () => view.references()?.secrets.onCheck())
  expect(view.statuses()["Secret/db"]).toBe("Found")
  expect(view.readSecret.mock.calls).toEqual([["c1", "shop", "db"]])
  expect(view.references()?.secretsReadAt).not.toBeNull()
  await view.refresh()
  expect(view.reads()).toHaveLength(4)
  expect(view.readSecret).toHaveBeenCalledTimes(1)
  expect(view.statuses()["Secret/db"]).toBe("Found")
  // Secrets are not read through the other existence-check path (readObject).
  expect(view.reads().join()).not.toContain("Secret")
})

it("gathers and counts what is missing at the top, and opens from the start while a reason section is shown", async () => {
  const waiting = { waiting: { reason: "CreateContainerConfigError" } }
  const view = setup({
    open: [],
    object: pod({
      status: {
        phase: "Pending",
        containerStatuses: [{ name: "app", ready: false, state: waiting }],
      },
    }),
    maps: { "c1 ConfigMap/conf": { data: {} } },
  })
  expect(view.references()?.initiallyOpen).toBe(true)
  await waitFor(() =>
    expect(view.references()?.problem).toBe("1 missing, Secrets not checked"),
  )
  expect(view.references()?.lines[0]).toMatchObject({
    key: "ConfigMap/conf",
    status: { text: "Key missing: level", problem: true },
  })
})

it("makes a ConfigMap written after startup a row that may hold old values", async () => {
  const view = setup()
  await waitFor(() =>
    expect(view.references()?.lines[0]).toMatchObject({
      key: "ConfigMap/conf",
      lastWrite: { manager: "kubectl", time: at(60) },
      freshness: [{ text: "Started before the last write", stale: true }],
    }),
  )
  // If only the container restarts, environment variables become new.
  const status = {
    phase: "Running",
    conditions: [{ type: "Ready", status: "True" }],
    containerStatuses: [
      { name: "app", state: { running: { startedAt: at(120) } } },
    ],
  }
  await view.rerender({ object: pod({ status }) })
  expect(
    view.references()?.lines.find(({ key }) => key === "ConfigMap/conf")
      ?.freshness,
  ).toEqual([{ text: "Started after the last write", stale: false }])
})

it("does not read another target on selection alone, and on click sends to the chosen tab's connection", async () => {
  const view = setup({ maps: { "c2 ServiceAccount/runner": {} } })
  await waitFor(() => expect(view.statuses()["ConfigMap/conf"]).toBe("Found"))
  await act(async () => view.references()?.place.onTab("t2"))
  await act(async () => view.references()?.place.onNamespace("live"))
  await view.refresh()
  expect(view.reads().filter((read) => read.startsWith("c2"))).toEqual([])
  expect(view.statuses()["ConfigMap/conf"]).toBe("Not checked")
  expect(view.references()?.place.checked).toBe(false)
  await act(async () => view.references()?.place.onCheck())
  expect(view.references()?.place).toMatchObject({ checked: true, missing: 1 })
  expect(view.reads().filter((read) => read.startsWith("c2"))).toEqual([
    "c2 live ConfigMap/conf",
    "c2 live ServiceAccount/runner",
  ])
  expect(view.statuses()).toEqual({
    "ConfigMap/conf": "Missing",
    "Secret/db": "Not checked",
    "ServiceAccount/runner": "Found",
  })
  expect(view.readSecret).not.toHaveBeenCalled()
  await act(async () => view.references()?.secrets.onCheck())
  expect(view.readSecret.mock.calls).toEqual([["c2", "live", "db"]])
  const line = view
    .references()
    ?.lines.find(({ key }) => key === "ConfigMap/conf")
  // Objects in another cluster cannot be opened, and are not compared with the current Pod's start
  // either.
  expect(line).toMatchObject({ target: null, lastWrite: null, freshness: [] })
})

it("on another target, does not check PVCs created together with the Pod, nor count them as missing", async () => {
  const object = pod({
    metadata: {
      name: "web",
      namespace: "shop",
      uid: "u-web",
      ownerReferences: [
        { controller: true, apiVersion: "apps/v1", kind: "StatefulSet" },
      ],
    },
    spec: {
      serviceAccountName: "runner",
      containers: [{ name: "app" }],
      volumes: [
        {
          name: "scratch",
          ephemeral: {
            volumeClaimTemplate: { spec: { storageClassName: "ssd" } },
          },
        },
        { name: "data", persistentVolumeClaim: { claimName: "data-web" } },
        { name: "shared", persistentVolumeClaim: { claimName: "shared" } },
      ],
    },
  })
  const view = setup({
    object,
    maps: {
      "c1 PersistentVolumeClaim/web-scratch": {},
      "c1 PersistentVolumeClaim/data-web": {},
      "c1 PersistentVolumeClaim/shared": {},
      "c1 StorageClass/ssd": {},
      "c2 ServiceAccount/runner": {},
    },
  })
  await waitFor(() =>
    expect(view.statuses()).toHaveProperty("PersistentVolumeClaim/web-scratch"),
  )
  await act(async () => view.references()?.place.onTab("t2"))
  await act(async () => view.references()?.place.onCheck())
  expect(view.statuses()).toEqual({
    "PersistentVolumeClaim/shared": "Missing",
    "ServiceAccount/runner": "Found",
    "StorageClass/ssd": "Missing",
  })
  expect(view.references()?.place.missing).toBe(2)
})

it("keeps Environment values, Secret results and the summary unchanged when another target is selected and checked", async () => {
  const view = setup({
    open: ["references", "environment"],
    maps: {
      "c2 ConfigMap/conf": { data: { level: "OTHER CLUSTER" } },
      "c2 ServiceAccount/runner": {},
    },
  })
  await waitFor(() => expect(view.statuses()["ConfigMap/conf"]).toBe("Found"))
  const before = JSON.stringify(view.environment()?.containers)
  expect(before).toContain("debug")
  expect(before).toContain('"Not checked"')
  await act(async () => view.references()?.place.onTab("t2"))
  expect(JSON.stringify(view.environment()?.containers)).toBe(before)
  await act(async () => view.references()?.place.onCheck())
  await act(async () => view.references()?.secrets.onCheck())
  expect(view.statuses()["Secret/db"]).toBe("Found")
  expect(JSON.stringify(view.environment()?.containers)).toBe(before)
  expect(view.references()?.summary).toBe("3, Secrets not checked")
  expect(view.references()?.problem).toBe("")
})

it("loses the target to read, without picking another tab, when the chosen tab is closed", async () => {
  const view = setup()
  await act(async () => view.references()?.place.onTab("closed"))
  expect(view.references()?.place).toMatchObject({
    tabId: null,
    elsewhere: true,
    ready: false,
  })
})

it("remembers a 403 with its reason and resends on Refresh", async () => {
  const view = setup({ maps: { "c1 ConfigMap/conf": "forbidden" } })
  await waitFor(() =>
    expect(view.statuses()["ConfigMap/conf"]).toBe("Can't tell: forbidden"),
  )
  expect(view.references()?.notes).toEqual(["ConfigMap/conf: cannot get it"])
  const count = () =>
    view.reads().filter((read) => read.endsWith("ConfigMap/conf")).length
  view.sections.clear()
  await view.rerender()
  view.sections.add("references")
  await view.rerender()
  expect(count()).toBe(1)
  await view.refresh()
  expect(count()).toBe(2)
})

const DEPLOYMENT = RESOURCE_KINDS.filter(({ kind }) => kind === "Deployment")[0]
const deployment = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "u-web" },
  spec: {
    selector: { matchLabels: { app: "web" } },
    template: { spec: { containers: SPEC.containers } },
  },
}
const member = (index: number, owned = true, change: object = {}) => ({
  row: { key: `p${index}`, object: { status: pod().status } },
  owned,
  terminating: false,
  finished: false,
  ...change,
})
const withPods = (pods: unknown[]) =>
  ({ trouble: null, pods: { pods } }) as unknown as WorkloadSections

it("reads the Pods under a workload only once, and also writes about uncountable Pods", async () => {
  const old = {
    ...pod(),
    spec: { ...SPEC, imagePullSecrets: [{ name: "reg" }] },
  }
  const view = setup({
    kind: DEPLOYMENT,
    object: deployment,
    maps: {
      "c1 ServiceAccount/default": { imagePullSecrets: [{ name: "reg" }] },
    },
    rows: [old, old, old],
    workload: withPods([
      member(0),
      member(1),
      member(2, false),
      member(3),
      member(1, true, { terminating: true }),
    ]),
  })
  await waitFor(() =>
    expect(
      view.references()?.lines.find(({ key }) => key === "ConfigMap/conf")
        ?.freshness,
    ).toEqual([
      { text: "2 of 2 pods started before the last write", stale: true },
      {
        text: "Can't tell for 1 pod: could not check whether this workload owns it",
        stale: false,
        unsure: true,
      },
    ]),
  )
  expect(view.readObjects).toHaveBeenCalledTimes(1)
  expect(view.references()?.notes.join()).toContain("Not compared: 1 pod")
  const lines = Object.fromEntries(
    (view.references()?.lines ?? []).map((line) => [line.key, line]),
  )
  // A pull setting copied from the ServiceAccount is not written as a reference of the Pod alone.
  expect(lines["Secret/reg"]).toMatchObject({
    note: "",
    where: ["imagePullSecrets (via ServiceAccount/default)"],
  })
  // A ServiceAccount used only by Pods mid-rollout.
  expect(lines["ServiceAccount/runner"].note).toBe(
    "in Pods, not in the current template",
  )
})

it("says so when the PVC is only waiting for its first Pod", async () => {
  const claim = {
    ...pod(),
    spec: {
      containers: [{ name: "app" }],
      volumes: [{ name: "data", persistentVolumeClaim: { claimName: "data" } }],
    },
  }
  const view = setup({
    object: claim,
    maps: {
      "c1 PersistentVolumeClaim/data": {
        status: { phase: "Pending" },
        spec: { storageClassName: "local" },
      },
      "c1 StorageClass/local": { volumeBindingMode: "WaitForFirstConsumer" },
    },
  })
  await waitFor(() =>
    expect(view.statuses()["PersistentVolumeClaim/data"]).toBe(
      "Found. Pending: waits for the first Pod",
    ),
  )
  expect(view.reads()).toContain("c1 - StorageClass/local")
})

const other = {
  "c2 ConfigMap/conf": { data: { level: "x" } },
  "c2 ServiceAccount/runner": {},
}
const checkOther = async (view: ReturnType<typeof setup>) => {
  await act(async () => view.references()?.place.onTab("t2"))
  await act(async () => view.references()?.place.onCheck())
  await act(async () => view.references()?.secrets.onCheck())
}

it("on another target, counts missing items as if about to run, and writes that the headline is the current place's value", async () => {
  const pulled = setup({
    object: pod({ spec: { ...SPEC, imagePullSecrets: [{ name: "gone" }] } }),
    maps: { ...other, "c1 ConfigMap/conf": { data: {} } },
  })
  await waitFor(() =>
    expect(pulled.references()?.problem).toBe("1 missing, Secrets not checked"),
  )
  await act(async () => pulled.references()?.secrets.onCheck())
  // The pull succeeds in the current place, so it is not counted as a problem.
  expect(pulled.references()?.problem).toBe("1 missing")
  await checkOther(pulled)
  expect(pulled.statuses()["Secret/gone"]).toBe("Missing (image pull secret)")
  expect(pulled.references()?.place.missing).toBe(1)
  expect(pulled.references()?.problem).toBe("1 missing here")

  const finished = setup({
    object: pod({ status: { phase: "Succeeded" } }),
    maps: { "c2 ServiceAccount/runner": {} },
  })
  await checkOther(finished)
  expect(finished.references()?.place.missing).toBe(1)
  expect(finished.references()?.finishedNote).toBe("")
})

it("does not read Secrets of another target either while the namespace is empty", async () => {
  const view = setup()
  await act(async () => view.references()?.place.onNamespace(" "))
  expect(view.references()?.place.ready).toBe(false)
  await act(async () => view.references()?.secrets.onCheck())
  expect(view.readSecret).not.toHaveBeenCalled()
})

it("lists undeterminable rows after rows from before startup, and makes missing objects unopenable", async () => {
  const names = ["fine", "unknown", "stale", "gone"]
  const view = setup({
    object: pod({
      spec: {
        containers: [
          {
            name: "app",
            envFrom: names.map((name) => ({ configMapRef: { name } })),
          },
        ],
      },
      status: {
        phase: "Running",
        containerStatuses: [
          { name: "app", state: { running: { startedAt: at(100) } } },
        ],
      },
    }),
    maps: {
      "c1 ConfigMap/fine": { metadata: wrote(10) },
      "c1 ConfigMap/unknown": { metadata: {} },
      "c1 ConfigMap/stale": { metadata: wrote(200) },
      "c1 ServiceAccount/default": {},
    },
  })
  await waitFor(() =>
    expect(
      view
        .references()
        ?.lines.filter(({ key }) => key.startsWith("ConfigMap/"))
        .map(({ key, target }) => [key, target !== null]),
    ).toEqual([
      ["ConfigMap/gone", false],
      ["ConfigMap/stale", true],
      ["ConfigMap/unknown", true],
      ["ConfigMap/fine", true],
    ]),
  )
})

it("does not read the closed References for a Pod without environment variables, even if Environment is remembered as opened", () => {
  const view = setup({
    open: ["environment"],
    object: pod({ spec: { containers: [{ name: "app" }] } }),
  })
  expect(view.reads()).toEqual([])
})

it("does not redo the Pod comparison on re-renders with unchanged values", async () => {
  const view = setup({
    kind: DEPLOYMENT,
    object: deployment,
    rows: [pod()],
    workload: withPods([member(0)]),
  })
  const freshness = () =>
    view.references()?.lines.find(({ key }) => key === "ConfigMap/conf")
      ?.freshness
  await waitFor(() => expect(freshness()).toHaveLength(1))
  const before = freshness()
  await view.rerender({ brief: (reason: string) => reason })
  expect(freshness()).toBe(before)
})

it("does not count missing items on finished Pods, and shows no section for kinds without a Pod definition", async () => {
  const view = setup({
    object: pod({ status: { phase: "Succeeded" } }),
    maps: { "c1 ConfigMap/conf": undefined },
  })
  await waitFor(() => expect(view.statuses()["ConfigMap/conf"]).toBe("Missing"))
  expect(view.references()?.problem).toBe("")
  expect(view.references()?.finishedNote).toBe(
    "This Pod has finished. Missing references no longer affect it.",
  )
  const service = setup({ object: { kind: "Service", spec: {} } })
  expect(service.references()).toBeUndefined()
})

it("shows whether there is an entry matching the image, including the ServiceAccount's pull Secrets", async () => {
  const view = setup({
    kind: {
      ...POD_KIND,
      group: "apps",
      kind: "Deployment",
      plural: "deployments",
    },
    object: {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "web", namespace: "shop", uid: "u-web" },
      spec: {
        template: {
          spec: {
            serviceAccountName: "runner",
            containers: [
              { name: "app", image: "ghcr.io/team/app:1" },
              { name: "proxy", image: "nginx" },
            ],
          },
        },
      },
    },
    maps: {
      "c1 ServiceAccount/runner": { imagePullSecrets: [{ name: "reg" }] },
    },
  })
  view.readSecret.mockResolvedValue({
    kind: "read",
    readAt: 1,
    object: { type: "kubernetes.io/dockerconfigjson" },
    registries: ["ghcr.io"],
  } as never)
  await waitFor(() =>
    expect(view.statuses()).toMatchObject({ "Secret/reg": "Not checked" }),
  )
  const covers = () =>
    view.references()?.notes.filter((note) => note.includes("pull secrets"))
  expect(covers()).toEqual([])
  await act(async () => view.references()?.secrets.onCheck())
  await waitFor(() =>
    expect(covers()).toEqual([
      "The image pull secrets have no entry for docker.io/library/nginx. The image can still be pulled if it is public or if the node has its own credentials.",
    ]),
  )
  expect(
    view.references()?.lines.find(({ key }) => key === "Secret/reg")?.status
      .notes,
  ).toEqual(["Registries: ghcr.io", "Has an entry for ghcr.io/team/app"])
})
