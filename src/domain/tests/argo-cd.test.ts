import { expect, it } from "vitest"
import {
  type ApplicationNode,
  applicationErrors,
  applicationKey,
  applicationPageUrl,
  applicationProblem,
  appSetOf,
  buildArgoCd,
  deploymentsOf,
  destinationLabel,
  IN_CLUSTER_SERVER,
  lastSyncOf,
  projectOf,
  syncHistoryOf,
} from "@/domain/argo-cd"
import {
  buildClusterMap,
  cardsOf,
  filterMap,
  type MapObject,
  refOf,
  rowsOf,
  subjectOf,
} from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

function object(
  kind: string,
  namespace: string,
  name: string,
  extra: { spec?: unknown; status?: unknown; appSet?: string } = {},
): MapObject {
  return {
    kind,
    metadata: {
      name,
      namespace,
      uid: `${kind}/${namespace}/${name}`,
      ownerReferences: extra.appSet
        ? [{ kind: "ApplicationSet", name: extra.appSet, uid: "set" }]
        : undefined,
    },
    spec: extra.spec,
    status: extra.status,
  }
}

// The default shape of Argo CD 3 (no health in status.resources).
const guestbook = object("Application", "argocd", "guestbook", {
  spec: {
    project: "default",
    source: {
      repoURL: "https://github.com/example/apps.git",
      path: "guestbook",
      targetRevision: "HEAD",
    },
    destination: { server: IN_CLUSTER_SERVER, namespace: "shop" },
    syncPolicy: { automated: { prune: true, selfHeal: false } },
  },
  status: {
    sync: { status: "OutOfSync", revision: "a".repeat(40) },
    health: { status: "Degraded", message: "Deployment web has failed" },
    resources: [
      {
        group: "apps",
        kind: "Deployment",
        namespace: "shop",
        name: "web",
        status: "Synced",
      },
      { kind: "Service", namespace: "shop", name: "web", status: "OutOfSync" },
      // A different kind with the same kind name (Knative's Service). Separate from the core
      // Service web.
      {
        group: "serving.knative.dev",
        kind: "Service",
        namespace: "shop",
        name: "web",
        status: "OutOfSync",
        requiresPruning: true,
      },
      {
        kind: "Service",
        namespace: "shop",
        name: "old",
        status: "OutOfSync",
        requiresPruning: true,
      },
      {
        kind: "ConfigMap",
        namespace: "shop",
        name: "web-config",
        status: "Synced",
      },
    ],
    operationState: {
      phase: "Failed",
      message: "one or more objects failed",
      finishedAt: "2026-12-06T10:00:00Z",
    },
    conditions: [{ type: "SyncError", message: "failed to sync" }],
  },
  appSet: "envs",
})
// An Application that deploys to another cluster. What it manages is not in this cluster.
const remote = object("Application", "argocd", "remote", {
  spec: {
    project: "default",
    sources: [
      {
        repoURL: "https://charts.example",
        chart: "redis",
        targetRevision: "1.0.0",
      },
      { repoURL: "https://github.com/example/values.git", ref: "values" },
    ],
    destination: { name: "prod", namespace: "shop" },
    syncPolicy: { automated: { enabled: false } },
  },
  status: {
    sync: { status: "Synced", revisions: ["1.0.0", "b".repeat(40)] },
    health: { status: "Healthy" },
    resources: [
      {
        group: "apps",
        kind: "Deployment",
        namespace: "shop",
        name: "web",
        status: "Synced",
      },
    ],
  },
})
// The app-of-apps parent.
const root = object("Application", "argocd", "root", {
  spec: {
    project: "platform",
    destination: { name: "in-cluster", namespace: "argocd" },
  },
  status: {
    sync: { status: "Synced" },
    health: { status: "Healthy" },
    resources: [
      {
        group: "argoproj.io",
        kind: "Application",
        namespace: "argocd",
        name: "guestbook",
        status: "Synced",
      },
    ],
  },
})

const argoCd = {
  applications: [guestbook, remote, root],
  applicationSets: [
    object("ApplicationSet", "argocd", "envs", {
      // selector is not a kind, so it is not counted. The same kinds are merged into one.
      spec: {
        generators: [{ list: {} }, { git: {}, selector: {} }, { list: {} }],
      },
      status: {
        conditions: [
          { type: "ErrorOccurred", status: "True", message: "bad template" },
        ],
        resources: [{ name: "guestbook", namespace: "argocd" }],
      },
    }),
  ],
  appProjects: [
    object("AppProject", "argocd", "platform", {
      spec: {
        destinations: [{ server: IN_CLUSTER_SERVER, namespace: "*" }],
        syncWindows: [
          {
            kind: "deny",
            schedule: "0 22 * * *",
            timeZone: "Asia/Tokyo",
            duration: "8h",
            applications: ["*"],
          },
          { kind: "allow", schedule: "0 9 * * *", duration: "1h" },
        ],
      },
    }),
  ],
}

it("reads an Application's sync, health, source, destination and automated sync", () => {
  const model = buildArgoCd(argoCd)
  if (!model) throw new Error("argo cd is missing")
  const [first, second, third] = model.applications

  // Ordered by name.
  expect(model.applications.map((app) => app.name)).toEqual([
    "guestbook",
    "remote",
    "root",
  ])
  expect(first).toMatchObject({
    key: applicationKey("argocd", "guestbook"),
    sync: "OutOfSync",
    argoHealth: "Degraded",
    health: "failing",
    message: "Deployment web has failed",
    sources: [
      {
        repoURL: "https://github.com/example/apps.git",
        path: "guestbook",
        targetRevision: "HEAD",
        chart: "",
        ref: "",
      },
    ],
    compared: [{ revision: "a".repeat(40), repoURL: "", path: "", chart: "" }],
    synced: [],
    controllerNamespace: "",
    destination: { server: IN_CLUSTER_SERVER, name: "", namespace: "shop" },
    local: true,
    autoSync: { prune: true, selfHeal: false },
    operation: {
      phase: "Failed",
      message: "one or more objects failed",
      finishedAt: "2026-12-06T10:00:00Z",
    },
    conditions: [{ type: "SyncError", message: "failed to sync" }],
    appSet: "envs",
    // Reachable from the parent (root).
    parent: applicationKey("argocd", "root"),
  })
  // By default in Argo CD 3, per-resource health is empty.
  expect(first.resources[0]).toEqual({
    group: "apps",
    kind: "Deployment",
    namespace: "shop",
    name: "web",
    sync: "Synced",
    argoHealth: "",
    prune: false,
  })
  // Multiple sources. The destination is given by name and is not this cluster. automated.enabled:
  // false means manual sync.
  expect(second).toMatchObject({
    sources: [
      {
        repoURL: "https://charts.example",
        chart: "redis",
        targetRevision: "1.0.0",
        path: "",
        ref: "",
      },
      // A source that only passes a values file has a ref.
      {
        repoURL: "https://github.com/example/values.git",
        chart: "",
        path: "",
        targetRevision: "",
        ref: "values",
      },
    ],
    // Holds the revision per source as an array without joining. If there is no source at
    // comparison time, it is not tied to a source.
    compared: [
      { revision: "1.0.0", repoURL: "" },
      { revision: "b".repeat(40), repoURL: "" },
    ],
    local: false,
    autoSync: null,
    health: "ok",
  })
  // The name in-cluster means this cluster.
  expect(third).toMatchObject({ local: true, children: [first.key] })
  expect(model.appSets.get("argocd/envs")).toMatchObject({
    generators: ["list", "git"],
  })
  expect(model.projects.get("argocd/platform")?.syncWindows[0]).toMatchObject({
    kind: "deny",
    schedule: "0 22 * * *",
    timeZone: "Asia/Tokyo",
    duration: "8h",
  })
  // A window without timeZone is interpreted as UTC.
  expect(model.projects.get("argocd/platform")?.syncWindows[1]?.timeZone).toBe(
    "UTC",
  )
})

it("marks only resources of Applications that deploy to this cluster", () => {
  const model = buildArgoCd(argoCd)
  // remote also lists shop/web, but it belongs to another cluster, so it is not marked.
  expect(model?.marks.get("apps/Deployment/shop/web")).toEqual([
    {
      app: applicationKey("argocd", "guestbook"),
      name: "guestbook",
      sync: "Synced",
      prune: false,
    },
  ])
  expect(model?.marks.get("/Service/shop/old")).toEqual([
    {
      app: applicationKey("argocd", "guestbook"),
      name: "guestbook",
      sync: "OutOfSync",
      prune: true,
    },
  ])
  // The Application itself is not marked; they are made parent and child.
  expect(model?.marks.has("argoproj.io/Application/argocd/guestbook")).toBe(
    false,
  )
})

it("makes no model without Argo CD data", () => {
  expect(buildArgoCd(null)).toBeNull()
})

it("decides the source in Argo CD's order: sourceHydrator, non-empty sources, source", () => {
  const sourcesOf = (spec: unknown) =>
    buildArgoCd({
      applications: [object("Application", "argocd", "app", { spec })],
      applicationSets: [],
      appProjects: [],
    })?.applications[0].sources
  const single = { repoURL: "https://single.example", path: "one" }
  const many = [{ repoURL: "https://many.example", path: "two" }]
  // If both exist, sources. Empty sources is treated as absent.
  expect(sourcesOf({ source: single, sources: many })).toMatchObject([
    { repoURL: "https://many.example", path: "two" },
  ])
  expect(sourcesOf({ source: single, sources: [] })).toMatchObject([
    { repoURL: "https://single.example", path: "one" },
  ])
  // sourceHydrator gives the sync destination (syncSource). If it has no repository, that of the
  // origin (drySource).
  expect(
    sourcesOf({
      source: single,
      sourceHydrator: {
        drySource: { repoURL: "https://dry.example", path: "base" },
        syncSource: { targetBranch: "env/prod", path: "prod" },
      },
    }),
  ).toEqual([
    {
      repoURL: "https://dry.example",
      path: "prod",
      chart: "",
      targetRevision: "env/prod",
      ref: "",
    },
  ])
  // If syncSource has repoURL, use it (a setup that puts the hydrated result in another
  // repository).
  expect(
    sourcesOf({
      sourceHydrator: {
        drySource: { repoURL: "https://dry.example", path: "base" },
        syncSource: {
          repoURL: "https://hydrated.example",
          targetBranch: "env/prod",
          path: "prod",
        },
      },
    })?.[0].repoURL,
  ).toBe("https://hydrated.example")
  // sourceHydrator is chosen before sources and source even if both exist.
  expect(
    sourcesOf({
      source: single,
      sources: many,
      sourceHydrator: {
        drySource: { repoURL: "https://dry.example", path: "base" },
        syncSource: { targetBranch: "env/prod", path: "prod" },
      },
    }),
  ).toEqual([
    {
      repoURL: "https://dry.example",
      path: "prod",
      chart: "",
      targetRevision: "env/prod",
      ref: "",
    },
  ])
  expect(sourcesOf({})).toEqual([])
})

const shopData = data({
  workloads: [
    object("Deployment", "shop", "web", {
      spec: { replicas: 1 },
      status: { readyReplicas: 1, updatedReplicas: 1 },
    }),
    object("Deployment", "shop", "batch", {
      spec: { replicas: 1 },
      status: { readyReplicas: 1, updatedReplicas: 1 },
    }),
  ],
  services: [
    object("Service", "shop", "web", { spec: { selector: { app: "web" } } }),
    object("Service", "shop", "old", { spec: { selector: { app: "gone" } } }),
  ],
  pods: [
    mapPod("shop", "web-1", {
      labels: { app: "web" },
      owner: {
        kind: "Deployment",
        name: "web",
        uid: "Deployment/shop/web",
        controller: true,
      },
      node: null,
    }),
  ],
  argoCd,
})

it("marks map rows with the managing Application and lists Applications in namespace cards", () => {
  const model = buildClusterMap(shopData)
  const shop = model.namespaces.find((entry) => entry.name === "shop")
  const argocd = model.namespaces.find((entry) => entry.name === "argocd")

  const web = shop?.workloads.find((entry) => entry.name === "web")
  expect(web?.argo.map((mark) => mark.name)).toEqual(["guestbook"])
  // The core Service web does not get the mark (Prune) of the Knative Service with the same name.
  expect(web?.services[0].argo).toEqual([
    {
      app: applicationKey("argocd", "guestbook"),
      name: "guestbook",
      sync: "OutOfSync",
      prune: false,
    },
  ])
  expect(shop?.workloads.find((entry) => entry.name === "batch")?.argo).toEqual(
    [],
  )
  // A Service that selects no Pods also holds marks.
  expect(shop?.loose.find((entry) => entry.name === "old")?.argo[0].prune).toBe(
    true,
  )
  // Applications are listed at the top of the card of their namespace. A failing Application counts
  // toward the card's state.
  expect(argocd?.applications.map((app) => app.name)).toEqual([
    "guestbook",
    "remote",
    "root",
  ])
  expect(argocd?.health).toBe("failing")
  if (!argocd) throw new Error("argocd is missing")
  expect(rowsOf(argocd).map((row) => row.type)).toEqual([
    "application",
    "application",
    "application",
  ])
  // Selecting an Application does not make it a reachability target. It opens in v1alpha1 in the
  // detail pane.
  expect(
    subjectOf(model, {
      type: "application",
      key: applicationKey("argocd", "guestbook"),
    }),
  ).toBeNull()
  expect(refOf("Application", "argocd", "guestbook")?.kind.version).toBe(
    "v1alpha1",
  )
  // In a cluster without Argo CD there are no marks or Applications.
  const plain = buildClusterMap(data({ workloads: shopData.workloads }))
  expect(plain.argoCd).toBeNull()
  expect(plain.namespaces[0].applications).toEqual([])
})

it("filtering by Application name keeps what it manages, and Problems only keeps failing Applications", () => {
  const model = buildClusterMap(shopData)
  const names = (query: string, problemsOnly = false) =>
    filterMap(model.namespaces, {
      text: query,
      problemsOnly: problemsOnly,
    }).map((namespace) => [
      namespace.name,
      [
        ...namespace.applications.map((app) => app.name),
        ...namespace.workloads.map((workload) => workload.name),
        ...namespace.loose.map((entry) => entry.name),
      ],
    ])

  expect(names("guestbook")).toEqual([
    ["argocd", ["guestbook"]],
    ["shop", ["web", "old"]],
  ])
  // The failing guestbook, and the problem-free remote and root. A Service that selects no Pods
  // remains as a warning.
  expect(names("", true)).toEqual([
    ["argocd", ["guestbook"]],
    ["shop", ["old"]],
  ])
})

it("grouping by Application puts managed items in its card and leaves the rest in namespace cards", () => {
  const model = buildClusterMap(shopData)
  const cards = cardsOf(model.namespaces, true)
  const summary = cards.map((card) => [
    card.id,
    card.rows.map((row) => row.key),
  ])

  // remote, which deploys to another cluster, is not made into a card. root manages only
  // Applications in this cluster.
  expect(summary).toEqual([
    [
      applicationKey("argocd", "guestbook"),
      [
        "Deployment/shop/web",
        "Deployment/shop/web/Service/shop/web",
        "loose/Service/shop/old",
      ],
    ],
    [applicationKey("argocd", "root"), []],
    [
      "argocd",
      [
        applicationKey("argocd", "guestbook"),
        applicationKey("argocd", "remote"),
        applicationKey("argocd", "root"),
      ],
    ],
    // What is not managed stays in the namespace card (the id is the namespace name so that arrows
    // can point to the namespace card).
    ["shop", ["Deployment/shop/batch"]],
  ])
  expect(cards[0].health).toBe("failing")
  // When ordered by namespace, it is as before.
  expect(cardsOf(model.namespaces, false).map((card) => card.id)).toEqual([
    "argocd",
    "shop",
  ])
})

it("when grouping by Application, keeps managed items in its card even if it is filtered out", () => {
  const model = buildClusterMap(shopData)
  // Matches only web, and guestbook drops out.
  const visible = filterMap(model.namespaces, {
    text: "web",
    problemsOnly: false,
  })
  expect(
    cardsOf(visible, true, model.namespaces).map((card) => [
      card.id,
      card.rows.map((row) => row.key),
    ]),
  ).toEqual([
    [
      applicationKey("argocd", "guestbook"),
      ["Deployment/shop/web", "Deployment/shop/web/Service/shop/web"],
    ],
  ])
})

it("app-of-apps does not include itself or Applications listed by ones deploying to another cluster", () => {
  const app = (
    name: string,
    destination: Record<string, string>,
    children: string[],
  ) =>
    object("Application", "argocd", name, {
      spec: { destination },
      status: {
        resources: children.map((child) => ({
          group: "argoproj.io",
          kind: "Application",
          namespace: "argocd",
          name: child,
        })),
      },
    })
  const model = buildArgoCd({
    applications: [
      // It also manages its own definition.
      app("self", { server: IN_CLUSTER_SERVER }, ["self", "leaf"]),
      // Deploys leaf of the same name to the Argo CD of another cluster.
      app("remote", { name: "prod" }, ["leaf"]),
      app("leaf", { server: IN_CLUSTER_SERVER }, []),
    ],
    applicationSets: [],
    appProjects: [],
  })
  const byName = (name: string) =>
    model?.applications.find((entry) => entry.name === name)

  expect(byName("self")).toMatchObject({
    parent: null,
    children: [applicationKey("argocd", "leaf")],
  })
  expect(byName("remote")?.children).toEqual([])
  expect(byName("leaf")?.parent).toBe(applicationKey("argocd", "self"))
})

it("with several app-of-apps parents listing a child, the first by name is parent, and it is in both", () => {
  const app = (name: string, children: string[]) =>
    object("Application", "argocd", name, {
      spec: { destination: { server: IN_CLUSTER_SERVER } },
      status: {
        resources: children.map((child) => ({
          group: "argoproj.io",
          kind: "Application",
          namespace: "argocd",
          name: child,
        })),
      },
    })
  const model = buildArgoCd({
    // Determined by the order after sorting, not the order received.
    applications: [
      app("second", ["leaf"]),
      app("first", ["leaf"]),
      app("leaf", []),
    ],
    applicationSets: [],
    appProjects: [],
  })
  const byName = (name: string) =>
    model?.applications.find((entry) => entry.name === name)

  expect(byName("leaf")?.parent).toBe(applicationKey("argocd", "first"))
  expect(byName("first")?.children).toEqual([applicationKey("argocd", "leaf")])
  expect(byName("second")?.children).toEqual([applicationKey("argocd", "leaf")])
})

it("marks ApplicationSet conditions with whether they indicate failure", () => {
  const model = buildArgoCd({
    applications: [],
    applicationSets: [
      object("ApplicationSet", "argocd", "set", {
        status: {
          conditions: [
            { type: "ErrorOccurred", status: "True" },
            { type: "ErrorOccurred", status: "False" },
            { type: "ParametersGenerated", status: "False" },
            { type: "ResourcesUpToDate", status: "True" },
            { type: "RolloutProgressing", status: "True" },
            { type: "InvalidRolloutConfig", status: "True" },
          ],
        },
      }),
    ],
    appProjects: [],
  })
  expect(
    model?.appSets
      .get("argocd/set")
      ?.conditions.map((condition) => condition.problem),
  ).toEqual([true, false, false, false, false, false])
})

it("a health named like an Object.prototype member is also idle as an undefined value", () => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "app", {
        status: { health: { status: "constructor" } },
      }),
    ],
    applicationSets: [],
    appProjects: [],
  })
  expect(model?.applications[0].health).toBe("idle")
})

it("Problems only keeps Applications that are only out of sync or preparing, and drops problem-free ones", () => {
  // Lists Applications where only one condition is true. Removing any one condition drops the
  // corresponding name.
  const app = (name: string, health: string | null, sync: string) =>
    object("Application", "argocd", name, {
      spec: { destination: { server: IN_CLUSTER_SERVER } },
      status: {
        sync: { status: sync },
        health: health === null ? undefined : { status: health },
      },
    })
  const model = buildClusterMap(
    data({
      argoCd: {
        applications: [
          app("failing", "Degraded", "Synced"),
          app("drift", "Healthy", "OutOfSync"),
          app("rolling", "Progressing", "Synced"),
          app("missing", "Missing", "Synced"),
          app("quiet", "Healthy", "Synced"),
          app("paused", "Suspended", "Synced"),
          app("unread", null, "Unknown"),
        ],
        applicationSets: [],
        appProjects: [],
      },
    }),
  )
  const kept = filterMap(model.namespaces, { text: "", problemsOnly: true })
    .flatMap((namespace) => namespace.applications.map((entry) => entry.name))
    .sort()
  expect(kept).toEqual(["drift", "failing", "missing", "rolling"])
})

it("errors blocking sync come from Conditions ending in Error and from the failed last sync", () => {
  const app = (status: unknown) => {
    const model = buildArgoCd({
      applications: [object("Application", "argocd", "app", { status })],
      applicationSets: [],
      appProjects: [],
    })
    const found = model?.applications[0]
    if (!found) throw new Error("app is missing")
    return found
  }
  const healthy = { sync: { status: "Synced" }, health: { status: "Healthy" } }
  const comparison = app({
    ...healthy,
    // The same type appearing repeatedly is merged into one.
    conditions: [
      { type: "ComparisonError", message: "path does not exist" },
      { type: "ComparisonError", message: "again" },
      { type: "SharedResourceWarning", message: "shared" },
    ],
  })
  expect(applicationErrors(comparison)).toEqual(["ComparisonError"])
  expect(applicationProblem(comparison)).toBe(true)
  // Warnings only (type ending in Warning) are not a problem.
  const warning = app({
    ...healthy,
    conditions: [{ type: "SharedResourceWarning", message: "shared" }],
  })
  expect(applicationErrors(warning)).toEqual([])
  expect(applicationProblem(warning)).toBe(false)
  // The most recent sync that ended Failed or Error is a problem, and one still running (Running)
  // is not.
  for (const [phase, errors] of [
    ["Failed", ["last sync Failed"]],
    ["Error", ["last sync Error"]],
    ["Running", []],
    ["Succeeded", []],
  ] as const) {
    const synced = app({ ...healthy, operationState: { phase } })
    expect(applicationErrors(synced)).toEqual(errors)
    expect(applicationProblem(synced)).toBe(errors.length > 0)
  }
  // If both Conditions and a sync failure exist, both are listed.
  expect(
    applicationErrors(
      app({
        ...healthy,
        conditions: [{ type: "InvalidSpecError", message: "bad" }],
        operationState: { phase: "Failed" },
      }),
    ),
  ).toEqual(["InvalidSpecError", "last sync Failed"])
})

it("Problems only keeps an Application with an error Condition even if healthy with unknown sync state", () => {
  const model = buildClusterMap(
    data({
      argoCd: {
        applications: [
          object("Application", "argocd", "broken", {
            spec: { destination: { server: IN_CLUSTER_SERVER } },
            status: {
              sync: { status: "Unknown" },
              health: { status: "Healthy" },
              conditions: [{ type: "ComparisonError", message: "no path" }],
            },
          }),
          object("Application", "argocd", "quiet", {
            spec: { destination: { server: IN_CLUSTER_SERVER } },
            status: {
              sync: { status: "Unknown" },
              health: { status: "Healthy" },
            },
          }),
        ],
        applicationSets: [],
        appProjects: [],
      },
    }),
  )
  const kept = filterMap(model.namespaces, {
    text: "",
    problemsOnly: true,
  }).flatMap((namespace) => namespace.applications.map((entry) => entry.name))
  expect(kept).toEqual(["broken"])
})

it.each([
  ["Healthy", "ok"],
  ["Progressing", "progressing"],
  // What is not yet created is treated as being prepared.
  ["Missing", "progressing"],
  ["Degraded", "failing"],
  // What is suspended or unknown is treated the same as having no Pods to run.
  ["Suspended", "idle"],
  ["Unknown", "idle"],
  ["", "idle"],
  ["SomethingNew", "idle"],
])("maps Argo CD health %j to map state %s", (status, expected) => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "app", {
        status: { health: { status } },
      }),
    ],
    applicationSets: [],
    appProjects: [],
  })
  expect(model?.applications[0].health).toBe(expected)
})

it("an Application without health is idle", () => {
  const model = buildArgoCd({
    applications: [object("Application", "argocd", "app")],
    applicationSets: [],
    appProjects: [],
  })
  expect(model?.applications[0]).toMatchObject({
    argoHealth: "",
    health: "idle",
  })
})

it("reads the individual fields of an Application and the resources it manages", () => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "app", {
        spec: { project: "platform" },
        status: {
          // If revision exists, it is read before revisions.
          sync: { status: "Synced", revision: "abc", revisions: ["x", "y"] },
          // Argo CD 2.x holds per-resource health on the Application.
          resources: [
            {
              group: "apps",
              kind: "Deployment",
              namespace: "shop",
              name: "web",
              status: "Synced",
              health: { status: "Healthy" },
            },
          ],
          summary: { externalURLs: ["https://app.example", ""] },
        },
      }),
    ],
    applicationSets: [],
    appProjects: [],
  })
  expect(model?.applications[0]).toMatchObject({
    compared: [{ revision: "abc" }],
    resources: [{ argoHealth: "Healthy" }],
    // Empty URLs are skipped. operation is null if there is no sync operation.
    externalURLs: ["https://app.example"],
    operation: null,
  })
})

it("reads AppProject description, destinations and sync windows", () => {
  const model = buildArgoCd({
    applications: [],
    applicationSets: [],
    appProjects: [
      object("AppProject", "argocd", "platform", {
        spec: {
          description: "shared platform",
          destinations: [
            { server: "*", namespace: "shop" },
            { name: "prod", namespace: "*" },
          ],
          syncWindows: [{ kind: "allow", manualSync: true }, { kind: "deny" }],
        },
      }),
    ],
  })
  const project = model?.projects.get("argocd/platform")
  expect(project).toEqual({
    name: "platform",
    namespace: "argocd",
    description: "shared platform",
    destinations: [
      { server: "*", name: "", namespace: "shop" },
      { server: "", name: "prod", namespace: "*" },
    ],
    syncWindows: expect.any(Array),
  })
  expect(project?.syncWindows.map((window) => window.manualSync)).toEqual([
    true,
    false,
  ])
})

it("marks cluster-scoped resources with empty namespace including the group", () => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "rbac", {
        spec: { destination: { server: IN_CLUSTER_SERVER } },
        status: {
          resources: [
            {
              group: "rbac.authorization.k8s.io",
              kind: "ClusterRole",
              name: "reader",
              status: "Synced",
            },
          ],
        },
      }),
    ],
    applicationSets: [],
    appProjects: [],
  })
  expect(
    model?.marks.get("rbac.authorization.k8s.io/ClusterRole//reader"),
  ).toEqual([
    {
      app: applicationKey("argocd", "rbac"),
      name: "rbac",
      sync: "Synced",
      prune: false,
    },
  ])
})

it("when Applications to this cluster manage the same resource, the earlier name is the owner", () => {
  const app = (name: string) =>
    object("Application", "argocd", name, {
      spec: { destination: { server: IN_CLUSTER_SERVER } },
      status: {
        resources: [
          {
            group: "apps",
            kind: "Deployment",
            namespace: "shop",
            name: "web",
            status: "Synced",
          },
        ],
      },
    })
  // Determined by name order, not the order received.
  const argo = {
    applications: [app("beta"), app("alpha")],
    applicationSets: [],
    appProjects: [],
  }
  expect(
    buildArgoCd(argo)
      ?.marks.get("apps/Deployment/shop/web")
      ?.map((mark) => mark.name),
  ).toEqual(["alpha", "beta"])

  const model = buildClusterMap(
    data({
      workloads: [
        object("Deployment", "shop", "web", {
          spec: { replicas: 1 },
          status: { readyReplicas: 1, updatedReplicas: 1 },
        }),
      ],
      argoCd: argo,
    }),
  )
  const rows = new Map(
    cardsOf(model.namespaces, true).map((card) => [
      card.id,
      card.rows.map((row) => row.key),
    ]),
  )
  // A row can be placed in only one place, so it is placed only in the first Application's card.
  expect(rows.get(applicationKey("argocd", "alpha"))).toEqual([
    "Deployment/shop/web",
  ])
  expect(rows.get(applicationKey("argocd", "beta"))).toEqual([])
})

it("same-named Applications differing only in namespace are followed as separate parents and children", () => {
  const web = {
    group: "apps",
    kind: "Deployment",
    namespace: "shop",
    name: "web",
  }
  const app = (
    namespace: string,
    name: string,
    children: { namespace: string; name: string }[] = [],
    managed: Record<string, string>[] = [],
  ) =>
    object("Application", namespace, name, {
      spec: { destination: { server: IN_CLUSTER_SERVER } },
      status: {
        resources: [
          ...children.map((child) => ({
            group: "argoproj.io",
            kind: "Application",
            ...child,
          })),
          ...managed,
        ],
      },
    })
  const model = buildArgoCd({
    applications: [
      // Two with the same name are passed in reverse namespace order.
      app("team-a", "app", [], [web]),
      app("argocd", "app", [], [web]),
      // Listing an Application not on the map does not make it a child.
      app("argocd", "root", [
        { namespace: "team-a", name: "app" },
        { namespace: "argocd", name: "ghost" },
      ]),
    ],
    applicationSets: [],
    appProjects: [],
  })
  const teamA = applicationKey("team-a", "app")
  expect(model?.applications.map((entry) => entry.key)).toEqual([
    applicationKey("argocd", "app"),
    teamA,
    applicationKey("argocd", "root"),
  ])
  const [argocdApp, teamAApp, root] = model?.applications ?? []
  expect(root.children).toEqual([teamA])
  expect(argocdApp.parent).toBeNull()
  expect(teamAApp.parent).toBe(root.key)
  // If they manage the same resource, marks are ordered by namespace even when names are the same.
  expect(
    model?.marks.get("apps/Deployment/shop/web")?.map((mark) => mark.app),
  ).toEqual([applicationKey("argocd", "app"), teamA])
})

it("an Application's project prefers the AppProject in its namespace, else a same name in another", () => {
  const project = (namespace: string, name: string) =>
    object("AppProject", namespace, name, {
      spec: { description: `${namespace}/${name}` },
    })
  const app = (namespace: string, name: string, projectName: string) =>
    object("Application", namespace, name, { spec: { project: projectName } })
  const model = buildArgoCd({
    applications: [
      app("argocd", "same", "platform"),
      app("team-a", "own", "platform"),
      app("team-a", "other", "tools"),
      app("team-a", "none", "missing"),
      app("team-a", "unset", ""),
    ],
    applicationSets: [],
    appProjects: [
      project("argocd", "platform"),
      project("team-a", "platform"),
      project("argocd", "tools"),
    ],
  })
  if (!model) throw new Error("argo cd is missing")
  const projectOfApp = (name: string) => {
    const found = model.applications.find((entry) => entry.name === name)
    if (!found) throw new Error(`${name} is missing`)
    return projectOf(model, found)?.description ?? null
  }
  expect(projectOfApp("same")).toBe("argocd/platform")
  // Even if there are two AppProjects with the same name, choose the one in its own namespace.
  expect(projectOfApp("own")).toBe("team-a/platform")
  // apps in any namespace: looks up an AppProject in another namespace by name.
  expect(projectOfApp("other")).toBe("argocd/tools")
  expect(projectOfApp("none")).toBeNull()
  expect(projectOfApp("unset")).toBeNull()
})

it("the ApplicationSet that created an Application is looked up only in the same namespace", () => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "plain"),
      object("Application", "argocd", "made", { appSet: "envs" }),
      object("Application", "team-a", "elsewhere", { appSet: "envs" }),
      object("Application", "argocd", "gone", { appSet: "removed" }),
    ],
    applicationSets: [object("ApplicationSet", "argocd", "envs")],
    appProjects: [],
  })
  if (!model) throw new Error("argo cd is missing")
  const setOf = (name: string): string | null => {
    const found = model.applications.find((entry) => entry.name === name)
    if (!found) throw new Error(`${name} is missing`)
    return appSetOf(model, found)?.name ?? null
  }
  expect(setOf("plain")).toBeNull()
  expect(setOf("made")).toBe("envs")
  // ApplicationSet is placed in the same namespace as the Application.
  expect(setOf("elsewhere")).toBeNull()
  expect(setOf("gone")).toBeNull()
})

it.each([
  [{ name: "prod" }, "prod"],
  [{ server: "https://prod.example" }, "https://prod.example"],
  [{ name: "prod", namespace: "shop" }, "prod / shop"],
  [
    { server: "https://prod.example", namespace: "shop" },
    "https://prod.example / shop",
  ],
  // If both name and URL exist, it is treated as pointing by name and shows the name.
  [{ name: "prod", server: "https://prod.example" }, "prod"],
  // Returns an empty string if the destination is empty (the screen replaces it with Unknown).
  [{}, ""],
])("writes destination %j as %j", (destination, expected) => {
  const model = buildArgoCd({
    applications: [
      object("Application", "argocd", "app", { spec: { destination } }),
    ],
    applicationSets: [],
    appProjects: [],
  })
  const app: ApplicationNode | undefined = model?.applications[0]
  if (!app) throw new Error("app is missing")
  expect(destinationLabel(app)).toBe(expected)
})

const historyApp = (over: Record<string, unknown> = {}) => ({
  metadata: { name: "web", namespace: "argocd" },
  spec: {
    destination: { name: "in-cluster", namespace: "shop" },
    revisionHistoryLimit: 2,
  },
  status: {
    history: [
      { id: 1, revision: "a1", deployedAt: "2026-12-01T00:00:00Z" },
      {
        id: 2,
        revision: "a2",
        deployedAt: "2026-12-03T00:00:00Z",
        initiatedBy: { username: "admin" },
      },
    ],
    operationState: {
      phase: "Failed",
      finishedAt: "2026-12-04T00:00:00Z",
      operation: { initiatedBy: { automated: true } },
      syncResult: {
        revision: "a3",
        resources: [
          { kind: "Service", name: "ok", status: "Synced" },
          {
            kind: "Job",
            name: "running",
            hookPhase: "Running",
            hookType: "PreSync",
          },
          { kind: "Deployment", name: "bad", status: "SyncFailed" },
        ],
      },
    },
    ...over,
  },
})

it("lists failed and running resources first in the last sync", () => {
  const last = lastSyncOf(historyApp())
  expect(last?.resources.map((resource) => resource.name)).toEqual([
    "bad",
    "running",
    "ok",
  ])
  expect(last?.initiatedBy).toBe("Automated")
  expect(lastSyncOf({ status: {} })).toBeNull()
})

it("results of resources failed after apply, or still waiting, are not only Synced", () => {
  const last = lastSyncOf({
    status: {
      operationState: {
        phase: "Failed",
        syncResult: {
          resources: [
            { name: "ok", status: "Synced", hookPhase: "Succeeded" },
            { name: "run", status: "Synced", hookPhase: "Running" },
            { name: "web", status: "Synced", hookPhase: "Failed" },
            { name: "bad", status: "SyncFailed", hookPhase: "Failed" },
            { name: "job", hookType: "PreSync", hookPhase: "Failed" },
          ],
        },
      },
    },
  })
  expect(last?.resources.map(({ name, result }) => [name, result])).toEqual([
    ["web", "Failed (Synced)"],
    ["bad", "SyncFailed"],
    ["job", "Failed"],
    ["run", "Running (Synced)"],
    ["ok", "Synced"],
  ])
})

it("sync history is newest first, and the initiator is empty if not recorded", () => {
  expect(
    syncHistoryOf(historyApp()).map(({ id, initiatedBy }) => [id, initiatedBy]),
  ).toEqual([
    [2, "admin"],
    [1, ""],
  ])
})

it("deployments of all Applications mix failed and running newest first, marking the end of capped history", () => {
  const running = {
    metadata: { name: "blog", namespace: "argocd" },
    status: {
      operationState: { phase: "Running", startedAt: "2026-12-02T00:00:00Z" },
    },
  }
  expect(
    deploymentsOf([historyApp(), running]).map(
      ({ name, outcome, limit, destination }) => [
        name,
        outcome,
        limit,
        destination,
      ],
    ),
  ).toEqual([
    ["web", "failed", null, "in-cluster / shop"],
    ["web", "synced", null, "in-cluster / shop"],
    ["blog", "running", null, ""],
    ["web", "synced", 2, "in-cluster / shop"],
  ])
  // A successful most recent operation is not shown twice with the history row.
  expect(
    deploymentsOf([historyApp({ operationState: { phase: "Succeeded" } })]),
  ).toHaveLength(2)
  // A failed dry run is not a deployment.
  expect(
    deploymentsOf([
      historyApp({
        operationState: {
          phase: "Failed",
          operation: { sync: { dryRun: true } },
        },
      }),
    ]),
  ).toHaveLength(2)
})

it("the Argo CD UI URL keeps the subpath and adds the namespace for Applications outside its own", () => {
  const url = (base: string, namespace: string) =>
    applicationPageUrl(base, "argocd", namespace, "web")
  expect(url("https://h.example", "argocd")).toBe(
    "https://h.example/applications/web",
  )
  expect(url("https://h.example/argo-cd/?x=1#y", "team-a")).toBe(
    "https://h.example/argo-cd/applications/team-a/web",
  )
})
