import { expect, it } from "vitest"
import type { ManifestChange } from "@/domain/forecast"
import {
  type PodList,
  podSelectorForecasts,
  type SelectorReads,
  selectorChanges,
  selectorEdit,
  serviceSelectorForecasts,
} from "@/domain/selector-impact"

const named = (name: string, spec: unknown) => ({ metadata: { name }, spec })
const app = (name: string) => ({ matchLabels: { app: name } })
const READS: SelectorReads = {
  services: [
    named("web", {
      selector: { app: "web", track: "stable" },
      ports: [{ port: 80, targetPort: "http" }],
    }),
    named("all", { selector: { app: "web" }, ports: [{ port: 80 }] }),
    named("next", { selector: { track: "next" } }),
  ],
  budgets: [
    named("web-pdb", { selector: { matchLabels: { track: "stable" } } }),
  ],
  policies: [
    named("base", { podSelector: app("web") }),
    named("stable-only", {
      podSelector: { matchLabels: { track: "stable" } },
      ingress: [{ ports: [{ port: "http" }] }],
    }),
  ],
}

const template = (labels: object, port = "http") => ({
  metadata: { labels },
  spec: {
    containers: [{ name: "app", ports: [{ name: port, containerPort: 8080 }] }],
  },
})
const STABLE = { app: "web", track: "stable" }
const deployment = (labels: object, port?: string) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "d1" },
  spec: { template: template(labels, port) },
})
const change = (before: unknown, after: unknown): ManifestChange => ({
  before,
  edited: after,
  after,
  checked: false,
})
const podOf = (
  name: string,
  labels: Record<string, string>,
  owner: object | null,
  phase = "Running",
) => ({
  metadata: {
    name,
    uid: name,
    labels,
    ownerReferences: owner ? [{ controller: true, ...owner }] : [],
  },
  spec: { containers: [{ ports: [{ name: "http", containerPort: 8080 }] }] },
  status: { phase },
})
const OWN = podOf(
  "web-abc-1",
  { ...STABLE, "pod-template-hash": "abc" },
  { kind: "ReplicaSet", name: "web-abc", uid: "rs1" },
)
const list = (...items: unknown[]): PodList => ({ items, gap: "" })

function forecasts(
  before: unknown,
  after: unknown,
  pods: PodList = list(OWN),
  complete = true,
) {
  const edit = selectorEdit(change(before, after))
  if (edit?.type !== "pods") throw new Error("not a Pod change")
  return podSelectorForecasts(before, edit, READS, pods, complete)
}

it("finds what drops out, newly matches and stays the same from label changes", () => {
  const { leaves, joins, stays } = selectorChanges(
    STABLE,
    { app: "web", track: "next" },
    READS,
  )
  const names = (entries: { name: string }[]) => entries.map(({ name }) => name)
  expect(names(leaves)).toEqual(["web", "web-pdb", "stable-only"])
  expect(names(joins)).toEqual(["next"])
  expect(names(stays)).toEqual(["all", "base"])
})

it("warns only when labels, named ports, or a Service's selector or targetPort change", () => {
  const web = deployment(STABLE)
  expect(selectorEdit(change(web, deployment(STABLE)))).toBeNull()
  // A difference in order only.
  expect(
    selectorEdit(change(web, deployment({ track: "stable", app: "web" }))),
  ).toBeNull()
  expect(selectorEdit(change(web, deployment(STABLE, "web")))?.type).toBe(
    "pods",
  )
  const cronJob = (labels: object) => ({
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: { name: "tick" },
    spec: { jobTemplate: { spec: { template: template(labels) } } },
  })
  expect(selectorEdit(change(cronJob({}), cronJob(STABLE)))).toMatchObject({
    after: { labels: STABLE },
  })
  const pod = (labels: object) => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: "one", labels },
    spec: {},
  })
  expect(selectorEdit(change(pod({}), pod(STABLE)))).toMatchObject({
    after: { labels: STABLE },
  })
  const service = (spec: object) => ({
    apiVersion: "v1",
    kind: "Service",
    spec,
  })
  const before = service({ selector: STABLE, ports: [{ port: 80 }] })
  expect(
    selectorEdit(
      change(
        before,
        service({ selector: STABLE, ports: [{ port: 80 }], type: "NodePort" }),
      ),
    ),
  ).toBeNull()
  expect(
    selectorEdit(
      change(
        before,
        service({
          selector: STABLE,
          ports: [{ port: 80, targetPort: "http" }],
        }),
      ),
    )?.type,
  ).toBe("service")
})

it("checks only kinds known to create Pods, not spec.template of other CRDs", () => {
  const edited = (apiVersion: string, kind: string) =>
    selectorEdit(
      change(
        { ...deployment(STABLE), apiVersion, kind },
        { ...deployment({ app: "web2" }), apiVersion, kind },
      ),
    )
  expect(edited("bitnami.com/v1alpha1", "SealedSecret")).toBeNull()
  expect(edited("cluster.x-k8s.io/v1beta1", "MachineDeployment")).toBeNull()
  // A kind of another group with the same name.
  expect(edited("example.com/v1", "Deployment")).toBeNull()
  for (const [apiVersion, kind] of [
    ["apps/v1", "StatefulSet"],
    ["apps/v1", "DaemonSet"],
    ["apps/v1", "ReplicaSet"],
    ["v1", "ReplicationController"],
    ["batch/v1", "Job"],
    ["argoproj.io/v1alpha1", "Rollout"],
  ])
    expect(edited(apiVersion, kind)?.type).toBe("pods")
})

it("a change to only a Service port number is not warned when targetPort is written", () => {
  const service = (port: object) => ({
    apiVersion: "v1",
    kind: "Service",
    spec: { selector: STABLE, ports: [port] },
  })
  expect(
    selectorEdit(
      change(
        service({ port: 80, targetPort: 8080 }),
        service({ port: 81, targetPort: 8080 }),
      ),
    ),
  ).toBeNull()
  // An omitted targetPort changes together with the number.
  expect(
    selectorEdit(change(service({ port: 80 }), service({ port: 81 })))?.type,
  ).toBe("service")
})

it("warns that endpoints vanish when a Service that drops out has only its own Pods", () => {
  const items = forecasts(
    deployment(STABLE),
    deployment({ app: "web", track: "next" }),
  )
  expect(items.map(({ tone, text }) => [tone, text])).toEqual([
    ["warning", "Selector impact: Service web stops selecting these pods"],
    [
      "effect",
      "Selector impact: Service next starts sending traffic to these pods",
    ],
    [
      "warning",
      "Selector impact: NetworkPolicy stable-only stops applying to these pods",
    ],
    [
      "effect",
      "Selector impact: PodDisruptionBudget web-pdb stops covering these pods",
    ],
  ])
  expect(items[0].details).toEqual([
    "Takes effect as pods are replaced.",
    "web: no other pod matches, so it will have no pods to send traffic to.",
  ])
  expect(items[2].details).toContain(
    "Still selected by base. Traffic that only stable-only allowed may be blocked.",
  )
})

it("no warning for a Service keeping other Deployments' Pods; if not all read, says unverifiable", () => {
  const before = deployment(STABLE)
  const after = deployment({ app: "web", track: "next" })
  const canary = podOf(
    "canary-1",
    { ...STABLE, "pod-template-hash": "xyz" },
    { kind: "ReplicaSet", name: "canary-xyz", uid: "rs2" },
  )
  const finished = podOf("old", STABLE, null, "Succeeded")
  const first = (pods: PodList) => forecasts(before, after, pods)[0]
  expect(first(list(OWN, canary, finished))).toMatchObject({
    tone: "effect",
    details: [
      "Takes effect as pods are replaced.",
      "web: still selects 1 other pod.",
    ],
  })
  expect(first(list(OWN, finished)).tone).toBe("warning")
  for (const pods of [
    { items: null, gap: "forbidden" },
    { items: [OWN], gap: "forbidden" },
  ])
    expect(first(pods)).toMatchObject({
      tone: "effect",
      details: [
        "Takes effect as pods are replaced.",
        "web: can't check whether other pods still match (forbidden).",
      ],
    })
})

it("renaming a port warns about Services and NetworkPolicies referring to it by name", () => {
  expect(
    forecasts(deployment(STABLE), deployment(STABLE, "web")),
  ).toMatchObject([
    {
      tone: "warning",
      text: "Selector impact: these pods do not declare port names that Services or NetworkPolicies refer to",
      details: [
        "Takes effect as pods are replaced.",
        "Service web, port 80: targetPort http (TCP)",
        "NetworkPolicy stable-only: ingress port http (TCP)",
      ],
    },
  ])
  // A name that was already missing is not this change's fault.
  expect(
    forecasts(deployment(STABLE, "a"), deployment(STABLE, "b")),
  ).toMatchObject([{ tone: "note" }])
})

it("says the matches are unchanged only when all three kinds were read completely", () => {
  const [before, after] = [
    deployment({ ...STABLE, note: "a" }),
    deployment({ ...STABLE, note: "b" }),
  ]
  expect(forecasts(before, after)).toMatchObject([
    {
      tone: "note",
      text: expect.stringContaining("starts or stops selecting"),
    },
  ])
  expect(forecasts(before, after, list(), false)).toEqual([])
})

const serviceEdit = (before: object, after: object) => {
  const service = (spec: object) => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: "web" },
    spec,
  })
  const edit = selectorEdit(change(service(before), service(after)))
  if (edit?.type !== "service") throw new Error("not a Service change")
  return edit
}

it("for a Service change, lists leaving and joining Pods per owner and says it takes effect immediately", () => {
  const next = podOf(
    "next-1",
    { app: "next" },
    { kind: "ReplicaSet", name: "next-abc", uid: "rs3" },
  )
  const ports = [{ port: 80, targetPort: "http" }]
  const edit = serviceEdit(
    { selector: { app: "web" }, ports },
    { selector: { app: "next" }, ports },
  )
  expect(serviceSelectorForecasts(edit, list(OWN, next))).toMatchObject([
    {
      text: "Selector impact: stops selecting 1 pod",
      details: [
        "Takes effect as soon as you save.",
        "ReplicaSet web-abc: 1 pod",
      ],
    },
    {
      text: "Selector impact: starts selecting 1 pod",
      details: [
        "Takes effect as soon as you save.",
        "ReplicaSet next-abc: 1 pod",
      ],
    },
  ])
})

it("warns about Services left with 0 endpoints and targetPorts with no matching name", () => {
  const ports = [{ port: 80, targetPort: "http" }]
  const lost = serviceEdit(
    { selector: { app: "web" }, ports },
    { selector: { app: "wbe" }, ports },
  )
  expect(serviceSelectorForecasts(lost, list(OWN))[0]).toMatchObject({
    tone: "warning",
    text: "Selector impact: this Service will select no pods",
  })
  // If not read completely, do not say 0.
  expect(
    serviceSelectorForecasts(lost, { items: [OWN], gap: "capped" }).map(
      ({ text }) => text,
    ),
  ).toEqual(["Selector impact: stops selecting 1 pod"])
  expect(serviceSelectorForecasts(lost, { items: null, gap: "x" })).toEqual([])

  const renamed = serviceEdit(
    { selector: { app: "web" }, ports },
    { selector: { app: "web" }, ports: [{ port: 80, targetPort: "web" }] },
  )
  expect(serviceSelectorForecasts(renamed, list(OWN))).toMatchObject([
    {
      tone: "warning",
      details: [
        "Takes effect as soon as you save.",
        "Port 80: targetPort web (TCP) is not declared by 1 of 1 pod",
      ],
    },
  ])
})
