import { expect, it } from "vitest"
import {
  buildClusterMap,
  type ClusterMapData,
  cardsOf,
  filterMap,
  type MapObject,
} from "@/domain/cluster-map"
import { NO_MAP_FILTER } from "@/domain/map-filter"
import { policyRows } from "@/domain/map-policies"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

const object = (kind: string, name: string, spec: unknown): MapObject => ({
  kind,
  metadata: { name, namespace: "shop", uid: `${kind}/${name}` },
  spec,
})
const template = (labels: Record<string, string>) => ({
  template: { metadata: { labels } },
})
const policy = (
  name: string,
  matchLabels?: Record<string, string>,
  more: Record<string, unknown> = {},
) =>
  object("NetworkPolicy", name, {
    podSelector: matchLabels ? { matchLabels } : {},
    policyTypes: ["Ingress"],
    ...more,
  })

const DATA = data({
  namespaces: [{ kind: "Namespace", metadata: { name: "shop", uid: "shop" } }],
  pods: [
    mapPod("shop", "web", { labels: { app: "web" } }),
    mapPod("shop", "done", { labels: { app: "done" }, phase: "Succeeded" }),
  ],
  workloads: [
    object("Deployment", "idle", { replicas: 0, ...template({ app: "idle" }) }),
    object("CronJob", "backup", {
      schedule: "0 3 * * *",
      jobTemplate: { spec: template({ app: "backup" }) },
    }),
  ],
  networkPolicies: [
    policy("typo", { app: "wbe" }),
    policy("web", { app: "web" }),
    policy("idle", { app: "idle" }),
    policy("backup", { app: "backup" }),
    policy("done", { app: "done" }),
    policy("all"),
  ],
})

const looseOf = (parts: Partial<ClusterMapData> = {}) =>
  buildClusterMap({ ...DATA, ...parts })
    .namespaces.flatMap(({ loose }) => loose)
    .map(({ kind, name, note, warning }) => ({ kind, name, note, warning }))

it("makes warning rows only for policies that select no Pod or template", () => {
  expect(looseOf()).toEqual([
    {
      kind: "NetworkPolicy",
      name: "typo",
      note: "Selects no pods right now",
      warning: true,
    },
  ])
  // A policy placed ahead in a namespace with no Pods or workloads is not warned about. It is
  // warned about if there is at least a template.
  const empty = {
    pods: [],
    workloads: [],
    networkPolicies: [policy("typo", { app: "wbe" })],
  }
  expect(looseOf(empty)).toEqual([])
  expect(
    policyRows(buildClusterMap({ ...DATA, ...empty }), "shop"),
  ).toMatchObject([
    { warning: false, note: "No pods in this namespace right now" },
  ])
  expect(looseOf({ pods: [] })).toMatchObject([
    { name: "typo" },
    { name: "web" },
    { name: "done" },
  ])
  // An empty podSelector is not warned about even in a namespace with no Pods at all.
  expect(
    looseOf({ pods: [], workloads: [], networkPolicies: [policy("all")] }),
  ).toEqual([])
})

it("does not warn unless Pod or workload kinds are fully read", () => {
  for (const kind of ["Pod", "Deployment", "CronJob"]) {
    expect(looseOf({ truncated: [kind] })).toEqual([])
    expect(
      looseOf({ failed: [{ kind, reason: "forbidden", partial: false }] }),
    ).toEqual([])
    expect(looseOf({ pending: [kind] })).toEqual([])
  }
})

it("does not warn about ones that match the template of an old ReplicaSet not shown as a row", () => {
  const old: MapObject = {
    ...object("ReplicaSet", "roll-1", {
      replicas: 0,
      ...template({ app: "wbe" }),
    }),
  }
  old.metadata.ownerReferences = [
    { kind: "Rollout", name: "roll", uid: "r", controller: true },
  ]
  const parts = { workloads: [...DATA.workloads, old] }
  expect(looseOf(parts)).toEqual([])
  expect(
    policyRows(buildClusterMap({ ...DATA, ...parts }), "shop").find(
      ({ name }) => name === "typo",
    ),
  ).toMatchObject({
    workloads: [],
    warning: false,
    note: "Matches only finished pods or an old ReplicaSet",
  })
})

it("warning policies remain under Problems only and the name filter", () => {
  const { namespaces } = buildClusterMap(DATA)
  const names = (filter: Partial<typeof NO_MAP_FILTER>) =>
    filterMap(namespaces, { ...NO_MAP_FILTER, ...filter }).flatMap(
      ({ loose }) => loose.map(({ name }) => name),
    )
  expect(names({ problemsOnly: true })).toEqual(["typo"])
  expect(names({ text: "typ" })).toEqual(["typo"])
  expect(names({ text: "backup" })).toEqual([])
})

it("lists the selected workloads per policy, separating those that match only the template", () => {
  const rows = policyRows(buildClusterMap(DATA), "shop")
  expect(
    rows.map(({ name, selects, workloads, note, warning }) => [
      name,
      selects,
      workloads.map(
        ({ workload, running }) =>
          `${workload.name}${running ? "" : " (no running pods)"}`,
      ),
      note,
      warning,
    ]),
  ).toEqual([
    [
      "all",
      "every pod in this namespace",
      ["backup (no running pods)", "idle (no running pods)", "web"],
      "",
      false,
    ],
    ["backup", "app=backup", ["backup (no running pods)"], "", false],
    [
      "done",
      "app=done",
      [],
      "Matches only finished pods or an old ReplicaSet",
      false,
    ],
    ["idle", "app=idle", ["idle (no running pods)"], "", false],
    ["typo", "app=wbe", [], "Selects no pods right now", true],
    ["web", "app=web", ["web"], "", false],
  ])
  expect(rows[0].directions).toBe("Ingress")
  expect(policyRows(buildClusterMap(DATA), "other")).toEqual([])
})

it("writes a rule with no matching peer Pod as a fact, not a warning, and writes nothing for rules pointing to unread places", () => {
  const rule = (...from: unknown[]) => ({ from })
  const peers = policy(
    "web",
    { app: "web" },
    {
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        rule({ podSelector: { matchLabels: { app: "web" } } }),
        rule({ podSelector: { matchLabels: { app: "none" } } }),
        rule({ ipBlock: { cidr: "10.0.0.0/8" } }),
        {},
      ],
      egress: [
        { to: [{ namespaceSelector: { matchLabels: { team: "none" } } }] },
      ],
    },
  )
  const facts = (parts: Partial<ClusterMapData> = {}) => {
    const [row] = policyRows(
      buildClusterMap({ ...DATA, networkPolicies: [peers], ...parts }),
      "shop",
    )
    expect(row.warning).toBe(false)
    return row.facts
  }
  expect(facts()).toEqual([
    "Ingress rule 2: no pod matches its peers right now",
    "Egress rule 1: no pod matches its peers right now",
  ])
  // On a map of a single namespace, a rule pointing to another namespace is not said to have no
  // match.
  expect(facts({ scope: "shop" })).toEqual([
    "Ingress rule 2: no pod matches its peers right now",
  ])
  expect(facts({ truncated: ["Pod"] })).toEqual([])
})

it("the row of a policy that selects nothing stays in the managing Application's card under By application too", () => {
  const application: MapObject = {
    kind: "Application",
    metadata: { name: "shop", namespace: "argocd", uid: "app" },
    spec: {
      destination: {
        server: "https://kubernetes.default.svc",
        namespace: "shop",
      },
    },
    status: {
      resources: [
        {
          group: "networking.k8s.io",
          kind: "NetworkPolicy",
          namespace: "shop",
          name: "typo",
          status: "Synced",
        },
      ],
    },
  }
  const { namespaces } = buildClusterMap({
    ...DATA,
    argoCd: {
      applications: [application],
      applicationSets: [],
      appProjects: [],
    },
  })
  const card = cardsOf(namespaces, true).find((entry) => entry.application)
  expect(
    card?.rows.map((row) => (row.type === "loose" ? row.loose.name : row.type)),
  ).toEqual(["typo"])
})
