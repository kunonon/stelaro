import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapObject, MapPod } from "@/domain/cluster-map"
import { mapPod } from "@/domain/tests/cluster-map-data"

function object(
  kind: string,
  namespace: string,
  name: string,
  extra: { spec?: unknown; status?: unknown } = {},
): MapObject {
  return {
    kind,
    metadata: { name, namespace, uid: `${kind}/${namespace}/${name}` },
    spec: extra.spec,
    status: extra.status,
  }
}

const pod = (name: string, owner: string, app: string): MapPod =>
  mapPod("shop", name, {
    labels: { app },
    owner: {
      kind: "Deployment",
      name: owner,
      uid: `Deployment/shop/${owner}`,
      controller: true,
    },
    node: null,
  })

const deployment = (name: string) =>
  object("Deployment", "shop", name, {
    spec: { replicas: 1 },
    status: { readyReplicas: 1 },
  })

const DATA: ClusterMapData = {
  namespaces: [],
  pods: [pod("web-1", "web", "web"), pod("batch-1", "batch", "batch")],
  workloads: [deployment("web"), deployment("batch")],
  services: [
    object("Service", "shop", "web", {
      spec: { selector: { app: "web" }, ports: [{ port: 80 }] },
    }),
  ],
  ingresses: [
    object("Ingress", "shop", "web", {
      spec: {
        rules: [
          {
            host: "shop.example.test",
            http: {
              paths: [
                { backend: { service: { name: "web", port: { number: 80 } } } },
              ],
            },
          },
        ],
      },
    }),
  ],
  networkPolicies: [],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
  argoCd: {
    applications: [
      object("Application", "argocd", "shop-web", {
        spec: {
          project: "platform",
          source: {
            repoURL: "https://github.com/example/shop.git",
            path: "deploy/web",
            targetRevision: "main",
          },
          destination: {
            server: "https://kubernetes.default.svc",
            namespace: "shop",
          },
        },
        status: {
          sync: { status: "OutOfSync" },
          health: { status: "Healthy" },
          resources: [
            {
              group: "apps",
              kind: "Deployment",
              namespace: "shop",
              name: "web",
              status: "Synced",
            },
            {
              kind: "Service",
              namespace: "shop",
              name: "web",
              status: "OutOfSync",
            },
            // Another kind with the same kind name (Knative's Service). The core Service web is not
            // marked, and the panel does not open it.
            {
              group: "serving.knative.dev",
              kind: "Service",
              namespace: "shop",
              name: "web",
              status: "Synced",
              requiresPruning: true,
            },
            {
              group: "networking.k8s.io",
              kind: "Ingress",
              namespace: "shop",
              name: "web",
              status: "Synced",
            },
            {
              kind: "ConfigMap",
              namespace: "shop",
              name: "web-config",
              status: "Synced",
            },
          ],
        },
      }),
    ],
    applicationSets: [],
    appProjects: [
      object("AppProject", "argocd", "platform", {
        spec: {
          destinations: [
            { server: "https://kubernetes.default.svc", namespace: "shop" },
          ],
        },
      }),
    ],
  },
}

afterEach(() => {
  cleanup()
  // Do not carry the console.error spy into the next test even if an expect fails midway.
  vi.restoreAllMocks()
})

function renderMap(data: ClusterMapData = DATA) {
  const onOpen = vi.fn()
  render(
    <ClusterMap
      data={data}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={onOpen}
      onShowNamespace={() => {}}
    />,
  )
  return { onOpen }
}

it("shows Argo CD Applications on rows and marks the managed ones", () => {
  renderMap()
  const argocd = screen.getByRole("group", { name: "Namespace argocd" })
  const app = within(argocd).getByTitle(
    "Application shop-web: OutOfSync, Healthy",
  )
  expect(app).toBeTruthy()
  expect(screen.getByText(/^1 Argo CD application\b/)).toBeTruthy()
  // Mark the workloads and Ingresses that are managed, and the out-of-sync Service. Do not mark
  // unmanaged ones.
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  expect(within(shop).getAllByText("Argo CD: shop-web (Synced)")).toHaveLength(
    2,
  )
  expect(within(shop).getByText("Argo CD: shop-web (OutOfSync)")).toBeTruthy()
  expect(within(shop).queryAllByText(/^Argo CD: /)).toHaveLength(3)
  // The mark of an Ingress bound to a Service is placed right after the Ingress (kept apart from
  // the Service's mark).
  const ingress = within(shop).getByTitle("Ingress web: shop.example.test")
  expect(ingress.nextElementSibling?.getAttribute("title")).toBe(
    "Argo CD: shop-web (Synced)",
  )
  const service = within(shop).getByTitle("Service web (ClusterIP)")
  expect(service.nextElementSibling?.getAttribute("title")).toBe(
    "Argo CD: shop-web (OutOfSync)",
  )
  // The legend explains how to read the marks.
  expect(
    within(screen.getByRole("complementary", { name: "Legend" })).getByText(
      "Out of sync with Git",
    ),
  ).toBeTruthy()
})

it("marks resources to be deleted on the next sync even when the sync status is unknown", () => {
  renderMap({
    ...DATA,
    argoCd: {
      applications: [
        object("Application", "argocd", "shop-web", {
          spec: { destination: { server: "https://kubernetes.default.svc" } },
          status: {
            resources: [
              // When there is a sync status, show it after the state.
              {
                group: "apps",
                kind: "Deployment",
                namespace: "shop",
                name: "web",
                status: "Synced",
                requiresPruning: true,
              },
              // The to-be-deleted mark is kept even without a sync status.
              {
                group: "apps",
                kind: "Deployment",
                namespace: "shop",
                name: "batch",
                requiresPruning: true,
              },
            ],
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  const synced = within(shop).getByTitle(
    "Argo CD: shop-web (Synced, will be pruned)",
  )
  expect(synced.getAttribute("data-state")).toBe("prune")
  const unknown = within(shop).getByTitle("Argo CD: shop-web (will be pruned)")
  expect(unknown.getAttribute("data-state")).toBe("prune")

  // The Resources list in the panel also shows Prune.
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(panel).getAllByText("Prune")).toHaveLength(2)
})

it("shows the content in the panel when an Application is selected, and dims unmanaged rows", () => {
  const { onOpen } = renderMap()
  fireEvent.click(screen.getByTitle("Application shop-web: OutOfSync, Healthy"))

  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(panel).getByText("Application in argocd")).toBeTruthy()
  expect(within(panel).getByText("Sync: OutOfSync")).toBeTruthy()
  expect(within(panel).getByText("deploy/web @ main")).toBeTruthy()
  expect(
    within(panel).getByText(
      /Allowed destinations: https:\/\/kubernetes.default.svc \/ shop/,
    ),
  ).toBeTruthy()
  expect(within(panel).getByText("Resources (5, 1 out of sync)")).toBeTruthy()
  // A kind not in the list is shown with its group and cannot be pressed.
  const knative = within(panel)
    .getByText("Service (serving.knative.dev) shop/web")
    .closest("button")
  expect(knative?.disabled).toBe(true)
  // For an Application without per-resource health, state just that fact.
  expect(
    within(panel).getByText(
      "Health is not reported per resource by this application.",
    ),
  ).toBeTruthy()
  expect(within(panel).queryByText(/Argo CD 3/)).toBeNull()

  // The unmanaged batch is dimmed, and the managed web is not.
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  const row = (name: string) =>
    within(shop)
      .getByTitle(new RegExp(`^Deployment ${name}:`))
      .closest("[data-dimmed]")
  expect(row("batch")?.getAttribute("data-dimmed")).toBe("true")
  expect(row("web")?.getAttribute("data-dimmed")).toBe("false")

  // Kinds not on the map open in the detail pane, and workloads on the map are selected.
  fireEvent.click(within(panel).getByText("ConfigMap shop/web-config"))
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({ kind: "ConfigMap", group: "" }),
      namespace: "shop",
      name: "web-config",
    }),
  )
  fireEvent.click(within(panel).getByRole("button", { name: "Open details" }))
  expect(onOpen).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({
        kind: "Application",
        version: "v1alpha1",
      }),
      name: "shop-web",
    }),
  )
  fireEvent.click(within(panel).getByText("Deployment shop/web"))
  const workload = screen.getByRole("complementary", { name: "Selection" })
  expect(within(workload).getByText("Deployment in shop")).toBeTruthy()
  // From the workload panel, you can return to the managing Application.
  fireEvent.click(within(workload).getByTitle("Select application shop-web"))
  expect(
    within(screen.getByRole("complementary", { name: "Selection" })).getByText(
      "Application in argocd",
    ),
  ).toBeTruthy()
})

it("shows a warning mark on the rows and By application card heading of an Application with errors blocking sync", () => {
  const [app] = DATA.argoCd?.applications ?? []
  const broken = {
    ...app,
    status: {
      ...(app.status as object),
      conditions: [{ type: "ComparisonError", message: "path does not exist" }],
      operationState: {
        phase: "Failed",
        message: "one or more objects failed",
      },
    },
  }
  renderMap({
    ...DATA,
    argoCd: {
      applications: [broken],
      applicationSets: [],
      appProjects: [],
    },
  })
  const label = "Errors: ComparisonError; last sync Failed"
  const argocd = screen.getByRole("group", { name: "Namespace argocd" })
  expect(within(argocd).getByTitle(label)).toBeTruthy()
  // Output the same text as visually hidden so that screen readers convey it too.
  expect(within(argocd).getByText(label).className).toContain("sr-only")
  // The row title (name and sync status) is not changed.
  expect(
    within(argocd).getByTitle("Application shop-web: OutOfSync, Healthy"),
  ).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  const card = screen.getByRole("group", { name: "Application shop-web" })
  expect(within(card).getByTitle(label)).toBeTruthy()
})

it("shows no warning mark for an Application without errors", () => {
  renderMap()
  expect(screen.queryByTitle(/^Errors: /)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  expect(screen.queryByTitle(/^Errors: /)).toBeNull()
})

it("groups managed items into Application cards in By application", () => {
  renderMap()
  fireEvent.click(screen.getByRole("button", { name: "By application" }))

  const card = screen.getByRole("group", { name: "Application shop-web" })
  expect(within(card).getByTitle(/^Deployment web:/)).toBeTruthy()
  // Show the sync status and health in the heading.
  expect(within(card).getByText("OutOfSync")).toBeTruthy()
  expect(within(card).getByTitle("Health: Healthy")).toBeTruthy()
  // Unmanaged ones remain in the namespace card.
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  expect(within(shop).getByTitle(/^Deployment batch:/)).toBeTruthy()
  expect(within(shop).queryByTitle(/^Deployment web:/)).toBeNull()
  // Pressing the card heading selects that Application.
  fireEvent.click(within(card).getByRole("button", { name: "shop-web" }))
  expect(
    within(screen.getByRole("complementary", { name: "Selection" })).getByText(
      "Application in argocd",
    ),
  ).toBeTruthy()
})

it("draws arrows to reachable rows even when a namespace card disappears in By application", () => {
  const tool = (name: string): MapPod => ({
    ...pod(name, "tool", "tool"),
    namespace: "ops",
    owner: null,
  })
  renderMap({
    ...DATA,
    pods: [...DATA.pods, tool("tool-1"), tool("tool-2")],
    // ops receives traffic only from batch.
    networkPolicies: [
      object("NetworkPolicy", "ops", "from-batch", {
        spec: {
          podSelector: {},
          policyTypes: ["Ingress"],
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {},
                  podSelector: { matchLabels: { app: "batch" } },
                },
              ],
            },
          ],
        },
      }),
    ],
    // All ops workloads are managed by tools.
    argoCd: {
      applications: [
        object("Application", "argocd", "tools", {
          spec: { destination: { server: "https://kubernetes.default.svc" } },
          status: {
            resources: ["tool-1", "tool-2"].map((name) => ({
              kind: "Pod",
              namespace: "ops",
              name,
            })),
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const arrows = () => document.querySelectorAll("svg path[marker-end]")
  fireEvent.click(screen.getByTitle(/^Deployment batch:/))
  // When arranged by namespace, one arrow to the ops card.
  expect(arrows()).toHaveLength(1)

  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  expect(screen.queryByRole("group", { name: "Namespace ops" })).toBeNull()
  const card = screen.getByRole("group", { name: "Application tools" })
  expect(within(card).getByText("tool-1")).toBeTruthy()
  expect(within(card).getByText("tool-2")).toBeTruthy()
  // One each to the two rows that moved to the Application card.
  expect(arrows()).toHaveLength(2)

  // Rows that remain are placed in the Application card even if the Application name does not match
  // the filter.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "tool-1" },
  })
  expect(screen.queryByRole("group", { name: "Namespace ops" })).toBeNull()
  expect(
    within(screen.getByRole("group", { name: "Application tools" })).getByText(
      "tool-1",
    ),
  ).toBeTruthy()
})

it("states in the panel why no arrows are drawn when the selection leaves the map through By application or the filter", () => {
  const tool: MapPod = {
    ...pod("tool-1", "tool", "tool"),
    namespace: "ops",
    owner: null,
  }
  renderMap({
    ...DATA,
    pods: [...DATA.pods, tool],
    // Make a map that can show reachability (the policy content does not matter).
    networkPolicies: [
      object("NetworkPolicy", "ops", "deny", {
        spec: { podSelector: {}, policyTypes: ["Ingress"] },
      }),
    ],
    argoCd: {
      applications: [
        object("Application", "argocd", "tools", {
          spec: { destination: { server: "https://kubernetes.default.svc" } },
          status: {
            resources: [{ kind: "Pod", namespace: "ops", name: "tool-1" }],
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const NOTE = "Not shown on the map in this view, so arrows are not drawn."
  const panel = () => screen.getByRole("complementary", { name: "Selection" })
  const ops = screen.getByRole("group", { name: "Namespace ops" })
  fireEvent.click(within(ops).getByRole("button", { name: "ops" }))
  expect(within(panel()).queryByText(NOTE)).toBeNull()

  // The ops workloads move to the Application card and the ops card disappears. The selection is
  // kept.
  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  expect(screen.queryByRole("group", { name: "Namespace ops" })).toBeNull()
  expect(within(panel()).getByText(NOTE)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  expect(within(panel()).queryByText(NOTE)).toBeNull()

  // Show the same text when the selected row is hidden by filtering.
  fireEvent.click(screen.getByTitle(/^Deployment batch:/))
  expect(within(panel()).queryByText(NOTE)).toBeNull()
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web" },
  })
  expect(screen.queryByTitle(/^Deployment batch:/)).toBeNull()
  expect(within(panel()).getByText(NOTE)).toBeTruthy()
})

it("counts a Degraded Application in the failing of the card heading", () => {
  const [app] = DATA.argoCd?.applications ?? []
  renderMap({
    ...DATA,
    argoCd: {
      applications: [
        {
          ...app,
          status: {
            sync: { status: "Synced" },
            health: { status: "Degraded" },
          },
        },
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const argocd = screen.getByRole("group", { name: "Namespace argocd" })
  expect(argocd.getAttribute("data-health")).toBe("failing")
  expect(within(argocd).getByText("1 failing")).toBeTruthy()
  // failing above the map counts only workloads, and Degraded appears in the Argo CD summary.
  expect(screen.getAllByText("1 failing")).toHaveLength(1)
  expect(screen.getByText("(1 degraded)")).toBeTruthy()
})

it("does not show degraded in the Argo CD summary when there is no Degraded Application", () => {
  renderMap()
  expect(screen.queryByText(/degraded/)).toBeNull()
})

it("does not show 0 in the Argo CD summary when the Application list could not be read", () => {
  const empty = { applications: [], applicationSets: [], appProjects: [] }
  renderMap({
    ...DATA,
    argoCd: empty,
    failed: [{ kind: "Application", reason: "forbidden", partial: false }],
  })
  expect(screen.queryByText(/^\d+ Argo CD application/)).toBeNull()
  expect(
    screen.getByText("Could not read: Application (forbidden)"),
  ).toBeTruthy()
  cleanup()

  // When read successfully with 0 items, show 0 so that it is clear Argo CD is installed.
  renderMap({ ...DATA, argoCd: empty })
  expect(screen.getByText(/^0 Argo CD applications/)).toBeTruthy()
})

it("shows neither Applications nor the switch on a cluster without Argo CD", () => {
  renderMap({ ...DATA, argoCd: null })
  expect(screen.queryByRole("group", { name: "Namespace argocd" })).toBeNull()
  expect(screen.queryByRole("button", { name: "By application" })).toBeNull()
  expect(screen.queryByText(/Argo CD/)).toBeNull()
})

it("adds that Pods may appear on ReplicaSet rows only when ReplicaSets could not all be read", () => {
  renderMap({ ...DATA, truncated: ["ReplicaSet"] })
  expect(
    screen.getByText(
      /only part is on the map: ReplicaSet\. Some pods may appear under their ReplicaSet instead of their Deployment\.$/,
    ),
  ).toBeTruthy()
  cleanup()

  renderMap({ ...DATA, truncated: ["Pod"] })
  expect(screen.getByText(/only part is on the map: Pod$/)).toBeTruthy()
  expect(screen.queryByText(/Some pods may appear/)).toBeNull()
})

it("shows a kind that failed while reading more with its reason on a line apart from the item limit, not under Could not read", () => {
  renderMap({
    ...DATA,
    failed: [
      { kind: "NetworkPolicy", reason: "forbidden", partial: false },
      { kind: "Pod", reason: "timeout", partial: true },
      { kind: "ReplicaSet", reason: "expired", partial: true },
    ],
    truncated: ["Pod", "ReplicaSet", "Service"],
  })
  expect(
    screen.getByText("Could not read: NetworkPolicy (forbidden)"),
  ).toBeTruthy()
  // The ReplicaSet note is attached to the end of rows that contain a ReplicaSet.
  const partway = screen.getByText(
    /^Reading stopped partway, only part is on the map: Pod \(timeout\), ReplicaSet \(expired\)\. Some pods may appear under their ReplicaSet instead of their Deployment\.$/,
  )
  expect(partway.getAttribute("role")).toBe("alert")
  // The item limit line does not list kinds that failed midway.
  expect(screen.getByText(/only part is on the map: Service$/)).toBeTruthy()
})

it("shows the count in the Argo CD summary when Applications were read partway, as when cut off at the limit", () => {
  renderMap({
    ...DATA,
    failed: [{ kind: "Application", reason: "timeout", partial: true }],
    truncated: ["Application"],
  })
  expect(screen.getByText(/^\d+ Argo CD application/)).toBeTruthy()
  expect(screen.queryByText(/^Could not read/)).toBeNull()
})

it("shows the selected workloads only when the selected workload's Service also selects other workloads", () => {
  const shared = (port: object) => ({
    ...DATA,
    pods: DATA.pods.map((entry) => ({
      ...entry,
      labels: { ...entry.labels, part: "shop" },
      ports:
        entry.name === "web-1"
          ? [{ name: "", port: 8080, protocol: "TCP" }]
          : [],
    })),
    services: [
      object("Service", "shop", "all", {
        spec: { selector: { part: "shop" }, ports: [port] },
      }),
    ],
  })
  const panel = () => screen.getByRole("complementary", { name: "Selection" })
  renderMap(DATA)
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  expect(within(panel()).queryByText("Selected workloads")).toBeNull()
  cleanup()

  renderMap(shared({ port: 80, targetPort: 8080 }))
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  const section = within(
    within(panel())
      .getByRole("heading", { name: "Selected workloads" })
      .closest("section") as HTMLElement,
  )
  expect(section.getByText("Service all selects 2 workloads")).toBeTruthy()
  expect(
    section.getByText(/declared by Deployment web but not by Deployment batch/),
  ).toBeTruthy()
  // The selected thing itself is not a pressable row.
  expect(section.queryByTitle("Select Deployment web")).toBeNull()
  expect(section.getByText("(selected)").parentElement?.textContent).toContain(
    "Deployment web",
  )
  // Pressing a row selects that workload.
  fireEvent.click(section.getByTitle("Select Deployment batch"))
  expect(within(panel()).getByRole("heading", { name: "batch" })).toBeTruthy()
})

it("does not treat old and new mid-rollout as separate workloads, and shows no warning, on a map that cannot read ReplicaSets", () => {
  const version = (name: string, ports: object[]) => ({
    ...pod(name, "web", "web"),
    owner: {
      kind: "ReplicaSet",
      apiVersion: "apps/v1",
      name: name.slice(0, -2),
      uid: `rs-${name}`,
      controller: true,
    },
    labels: { app: "web" },
    ports,
  })
  renderMap({
    ...DATA,
    workloads: [],
    pods: [
      version("web-old-1", []),
      version("web-new-1", [{ name: "", port: 8080, protocol: "TCP" }]),
    ] as typeof DATA.pods,
    services: [
      object("Service", "shop", "web", {
        spec: {
          selector: { app: "web" },
          ports: [{ port: 80, targetPort: 8080 }],
        },
      }),
    ],
    failed: [{ kind: "ReplicaSet", reason: "forbidden", partial: false }],
  })
  fireEvent.click(screen.getByTitle(/^ReplicaSet web-new:/))
  const section = within(
    screen
      .getByRole("heading", { name: "Selected workloads" })
      .closest("section") as HTMLElement,
  )
  expect(section.getByText("Service web selects the pods of:")).toBeTruthy()
  expect(
    section.getByText(/^ReplicaSets are shown instead of their owners/),
  ).toBeTruthy()
  expect(section.getByTitle("Select ReplicaSet web-old")).toBeTruthy()
  expect(section.queryByText(/declared by/)).toBeNull()
  expect(section.queryByText(/2 workloads/)).toBeNull()
})

it("lists under Exposed by only the Services that select the Pod when a Pod is selected", () => {
  const canary = pod("web-2", "web", "web")
  canary.labels = { app: "web", track: "canary" }
  renderMap({
    ...DATA,
    pods: [...DATA.pods, canary],
    services: [
      ...DATA.services,
      object("Service", "shop", "web-canary", {
        spec: { selector: { track: "canary" } },
      }),
    ],
  })
  const exposed = () =>
    within(screen.getByRole("complementary", { name: "Selection" }))
      .getByRole("heading", { name: "Exposed by" })
      .closest("section")
  // When a workload is selected, show all of its Services.
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  expect(
    within(exposed() as HTMLElement).getByText("Service web (ClusterIP, 80)"),
  ).toBeTruthy()
  expect(
    within(exposed() as HTMLElement).getByText(
      "Service web-canary (ClusterIP)",
    ),
  ).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: /^Pod web-1:/ }))
  expect(
    within(exposed() as HTMLElement).getByText("Service web (ClusterIP, 80)"),
  ).toBeTruthy()
  expect(
    within(exposed() as HTMLElement).queryByText(
      "Service web-canary (ClusterIP)",
    ),
  ).toBeNull()
})

it("warns on the row and panel about a Service with a port that has no target and an Ingress pointing at a missing port, and keeps them in Problems only", () => {
  const [ingress] = DATA.ingresses
  renderMap({
    ...DATA,
    services: [
      object("Service", "shop", "web", {
        spec: {
          selector: { app: "web" },
          ports: [{ name: "metrics", port: 9090, targetPort: "metrics" }],
        },
      }),
    ],
    ingresses: [ingress],
  })
  fireEvent.click(screen.getByRole("button", { name: "Problems only" }))
  const service = screen.getByTitle(
    "Service web (ClusterIP): port metrics has no endpoints",
  )
  const linked = screen.getByTitle(
    "Ingress web: shop.example.test. port 80 is not in this Service",
  )
  for (const row of [service, linked]) {
    expect(row.getAttribute("data-warning")).toBe("true")
    expect(row.querySelector("svg")).toBeTruthy()
  }
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(panel).getByText("Port metrics has no endpoints")).toBeTruthy()
  expect(within(panel).getByText("Port 80 is not in this Service")).toBeTruthy()
})

// Use the Application in DATA with its destination and managed resources changed.
function withApplication(
  destination: Record<string, string>,
  resources: Record<string, unknown>[],
): ClusterMapData {
  const [app] = DATA.argoCd?.applications ?? []
  return {
    ...DATA,
    argoCd: {
      applications: [
        {
          ...app,
          spec: { ...(app.spec as object), destination },
          status: { sync: { status: "OutOfSync" }, resources },
        },
      ],
      applicationSets: [],
      appProjects: [],
    },
  }
}

it("does not open or select the same-named objects of this cluster from the Resources of an Application deploying to another cluster", () => {
  const { onOpen } = renderMap(
    withApplication(
      { server: "https://prod.example.test", namespace: "shop" },
      [
        { group: "apps", kind: "Deployment", namespace: "shop", name: "web" },
        { kind: "ConfigMap", namespace: "shop", name: "web-config" },
      ],
    ),
  )
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  // The kind is in the list, so the group is not added.
  const deployment = within(panel)
    .getByText("Deployment shop/web")
    .closest("button")
  const config = within(panel)
    .getByText("ConfigMap shop/web-config")
    .closest("button")
  expect([deployment?.disabled, config?.disabled]).toEqual([true, true])
  if (deployment) fireEvent.click(deployment)
  expect(onOpen).not.toHaveBeenCalled()
  expect(within(panel).getByText(/Deployed to another cluster/)).toBeTruthy()
  expect(within(panel).getByText("Application in argocd")).toBeTruthy()
})

it("shows health in the body even for rows that cannot be opened, with no key warning for identical Conditions", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  const base = withApplication(
    { server: "https://prod.example.test", namespace: "shop" },
    [
      {
        kind: "ConfigMap",
        namespace: "shop",
        name: "web-config",
        status: "Synced",
        health: { status: "Degraded" },
      },
    ],
  )
  const [app] = base.argoCd?.applications ?? []
  const condition = { type: "SyncError", message: "failed" }
  renderMap({
    ...base,
    argoCd: {
      applications: [
        {
          ...app,
          status: {
            ...(app.status as object),
            conditions: [condition, condition],
          },
        },
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  const row = within(panel)
    .getByText("ConfigMap shop/web-config")
    .closest("button")
  expect(row?.disabled).toBe(true)
  expect(row?.textContent).toBe("ConfigMap shop/web-configDegradedSynced")
  expect(within(panel).getAllByText("SyncError")).toHaveLength(2)
  expect(
    error.mock.calls.some((call) => String(call[0]).includes("same key")),
  ).toBe(false)
})

it("sets aria-pressed to true only on the Pod row of the selected Pod", () => {
  renderMap()
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  const row = () =>
    within(screen.getByRole("complementary", { name: "Selection" })).getByRole(
      "button",
      { name: /web-1/ },
    )
  expect(row().getAttribute("aria-pressed")).toBe("false")
  fireEvent.click(row())
  expect(row().getAttribute("aria-pressed")).toBe("true")
})

it("lists Prune and out-of-sync rows first in Resources, and also opens kinds without a namespace", () => {
  const synced = Array.from({ length: 45 }, (_, index) => ({
    kind: "ConfigMap",
    namespace: "shop",
    name: `config-${index}`,
    status: "Synced",
  }))
  const { onOpen } = renderMap(
    withApplication(
      { server: "https://kubernetes.default.svc", namespace: "shop" },
      [
        ...synced,
        { kind: "Namespace", name: "shop", status: "OutOfSync" },
        {
          kind: "ConfigMap",
          namespace: "shop",
          name: "old",
          status: "Synced",
          requiresPruning: true,
        },
      ],
    ),
  )
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  const list = within(panel).getByText("ConfigMap shop/old").closest("ul")
  if (!list) throw new Error("list")
  const labels = within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent)
  expect(labels.slice(0, 2)).toEqual([
    "ConfigMap shop/oldPrune",
    "Namespace shopOutOfSync",
  ])
  expect(within(panel).getByText("and 7 more")).toBeTruthy()

  fireEvent.click(within(panel).getByText("Namespace shop"))
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({ kind: "Namespace" }),
      namespace: null,
      name: "shop",
    }),
  )
})

it("neither opens as a built-in kind nor selects a row owned by a CRD with the same kind name as a built-in", () => {
  // A Volcano Job (batch.volcano.sh) owns Pod train-0, and the Application manages the batch/v1 Job
  // train.
  const data = withApplication(
    { server: "https://kubernetes.default.svc", namespace: "shop" },
    [{ group: "batch", kind: "Job", namespace: "shop", name: "train" }],
  )
  const { onOpen } = renderMap({
    ...data,
    pods: [
      ...data.pods,
      {
        ...pod("train-0", "train", "train"),
        owner: {
          apiVersion: "batch.volcano.sh/v1alpha1",
          kind: "Job",
          name: "train",
          uid: "volcano-train",
          controller: true,
        },
      },
    ],
  })
  const selection = () =>
    screen.getByRole("complementary", { name: "Selection" })

  fireEvent.click(screen.getByTitle(/^Job train:/))
  expect(within(selection()).getByText("Job in shop")).toBeTruthy()
  expect(
    within(selection()).queryByRole("button", { name: "Open details" }),
  ).toBeNull()
  // A Pod can be opened even if its owner is a CRD.
  fireEvent.click(screen.getByTitle(/^Pod train-0:/))
  expect(
    within(selection()).getByRole("button", { name: "Open details" }),
  ).toBeTruthy()

  // The batch/v1 Job managed by the Application opens in the detail pane without selecting the
  // Volcano row on the map.
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  fireEvent.click(within(selection()).getByText("Job shop/train"))
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({ kind: "Job", group: "batch" }),
      name: "train",
    }),
  )
  expect(within(selection()).getByText("Application in argocd")).toBeTruthy()
})

it("selects the map row if the group matches, even for a CRD owner row not in the Resources list", () => {
  // Argo Rollouts' Rollout canary owns Pod canary-0, and the Application manages that Rollout.
  const data = withApplication(
    { server: "https://kubernetes.default.svc", namespace: "shop" },
    [
      {
        group: "argoproj.io",
        kind: "Rollout",
        namespace: "shop",
        name: "canary",
      },
    ],
  )
  const { onOpen } = renderMap({
    ...data,
    pods: [
      ...data.pods,
      {
        ...pod("canary-0", "canary", "canary"),
        owner: {
          apiVersion: "argoproj.io/v1alpha1",
          kind: "Rollout",
          name: "canary",
          uid: "rollout-canary",
          controller: true,
        },
      },
    ],
  })
  const selection = () =>
    screen.getByRole("complementary", { name: "Selection" })

  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  fireEvent.click(
    within(selection()).getByText("Rollout (argoproj.io) shop/canary"),
  )
  expect(within(selection()).getByText("Rollout in shop")).toBeTruthy()
  expect(onOpen).not.toHaveBeenCalled()
})

it("opens a Service and an Ingress in Resources with the kind whose group matches", () => {
  const { onOpen } = renderMap()
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })

  // Open the core Service, not the Knative Service with the same kind name.
  fireEvent.click(within(panel).getByText("Service shop/web"))
  expect(onOpen).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({ kind: "Service", group: "" }),
      namespace: "shop",
      name: "web",
    }),
  )
  fireEvent.click(within(panel).getByText("Ingress shop/web"))
  expect(onOpen).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: expect.objectContaining({
        kind: "Ingress",
        group: "networking.k8s.io",
      }),
      namespace: "shop",
      name: "web",
    }),
  )
})

// List Applications with different names whose destination is the same cluster.
const application = (
  name: string,
  resources: Record<string, unknown>[] = [],
  extra: { project?: string; appSet?: string } = {},
): MapObject => {
  const base = object("Application", "argocd", name, {
    spec: {
      project: extra.project,
      destination: { server: "https://kubernetes.default.svc" },
    },
    status: { resources },
  })
  return extra.appSet
    ? {
        ...base,
        metadata: {
          ...base.metadata,
          ownerReferences: [
            {
              kind: "ApplicationSet",
              name: extra.appSet,
              uid: `ApplicationSet/argocd/${extra.appSet}`,
              controller: true,
            },
          ],
        },
      }
    : base
}

it("navigates between app-of-apps parent and child from the panel, and dims only unrelated Application rows", () => {
  renderMap({
    ...DATA,
    argoCd: {
      applications: [
        application("root", [
          {
            group: "argoproj.io",
            kind: "Application",
            namespace: "argocd",
            name: "leaf",
          },
        ]),
        application("leaf"),
        application("other"),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const selection = () =>
    screen.getByRole("complementary", { name: "Selection" })
  const dimmed = (name: string) =>
    screen
      .getByTitle(new RegExp(`^Application ${name}:`))
      .closest("[data-dimmed]")
      ?.getAttribute("data-dimmed")

  fireEvent.click(screen.getByTitle(/^Application root:/))
  expect(within(selection()).getByText("Applications (1)")).toBeTruthy()
  // The selected Application and its children are not dimmed.
  expect([dimmed("root"), dimmed("leaf"), dimmed("other")]).toEqual([
    "false",
    "false",
    "true",
  ])

  // Selecting a child shows a button back to the parent. The parent is not dimmed.
  fireEvent.click(within(selection()).getByText("leaf"))
  expect(
    within(selection()).getByRole("heading", { name: "leaf" }),
  ).toBeTruthy()
  expect([dimmed("root"), dimmed("leaf"), dimmed("other")]).toEqual([
    "false",
    "false",
    "true",
  ])
  fireEvent.click(
    within(selection()).getByRole("button", { name: "Select parent root" }),
  )
  expect(
    within(selection()).getByRole("heading", { name: "root" }),
  ).toBeTruthy()
  expect(within(selection()).queryByText(/^Select parent/)).toBeNull()
})

it("shows the AppProject sync windows and ApplicationSet Generators in the Application panel", () => {
  renderMap({
    ...DATA,
    argoCd: {
      applications: [
        application("shop-set", [], { project: "platform", appSet: "shops" }),
      ],
      applicationSets: [
        object("ApplicationSet", "argocd", "shops", {
          spec: { generators: [{ list: { elements: [] } }, { git: {} }] },
          status: {
            conditions: [
              { type: "ErrorOccurred", status: "False", message: "no error" },
              {
                type: "ResourcesUpToDate",
                status: "True",
                message: "All applications are up to date",
              },
            ],
          },
        }),
      ],
      appProjects: [
        object("AppProject", "argocd", "platform", {
          spec: {
            syncWindows: [
              {
                kind: "deny",
                schedule: "0 22 * * *",
                duration: "1h",
                manualSync: true,
              },
            ],
          },
        }),
      ],
    },
  })
  fireEvent.click(screen.getByTitle(/^Application shop-set:/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(
    within(panel).getByText(
      "Sync window: deny 0 22 * * * for 1h (manual sync allowed)",
    ),
  ).toBeTruthy()
  expect(within(panel).getByText("shops")).toBeTruthy()
  expect(within(panel).getByText("Generators: list, git")).toBeTruthy()
  // Show only the true states.
  expect(
    within(panel).getByText(
      "ResourcesUpToDate: All applications are up to date",
    ),
  ).toBeTruthy()
  expect(within(panel).queryByText(/ErrorOccurred/)).toBeNull()
})

it("also dims unmanaged Services and unbound rows when an Application is selected, but not a Service of which only the Ingress is managed", () => {
  const data = withApplication(
    { server: "https://kubernetes.default.svc", namespace: "shop" },
    [
      { group: "apps", kind: "Deployment", namespace: "shop", name: "web" },
      { kind: "Service", namespace: "shop", name: "web" },
      {
        group: "networking.k8s.io",
        kind: "Ingress",
        namespace: "shop",
        name: "front",
      },
      {
        group: "networking.k8s.io",
        kind: "Ingress",
        namespace: "shop",
        name: "lost",
      },
    ],
  )
  const toBatch = { selector: { app: "batch" } }
  renderMap({
    ...data,
    services: [
      ...data.services,
      object("Service", "shop", "metrics", { spec: toBatch }),
      object("Service", "shop", "front", { spec: toBatch }),
      object("Service", "shop", "orphan", {
        spec: { selector: { app: "none" } },
      }),
    ],
    ingresses: [
      ...data.ingresses,
      object("Ingress", "shop", "front", {
        spec: { defaultBackend: { service: { name: "front" } } },
      }),
      object("Ingress", "shop", "lost", {
        spec: { defaultBackend: { service: { name: "ghost" } } },
      }),
    ],
  })
  fireEvent.click(screen.getByTitle(/^Application shop-web:/))
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  const row = (title: string) =>
    within(shop).getByTitle(title).closest("[data-dimmed]")
  const dimmed = (title: string) => row(title)?.getAttribute("data-dimmed")

  expect(dimmed("Service web (ClusterIP)")).toBe("false")
  // The Service itself is not managed, but the Ingress bound to it is.
  expect(dimmed("Service front (ClusterIP)")).toBe("false")
  expect(dimmed("Service metrics (ClusterIP)")).toBe("true")
  // Rows bound to nothing are also dimmed if not managed.
  expect(dimmed("Service orphan: selects no pods")).toBe("true")
  expect(dimmed("Ingress lost: → ghost (service not found)")).toBe("false")
})

it("shows the reason on Service and Ingress rows bound to nothing, and marks the problematic ones as warnings", () => {
  const warning = (title: string) =>
    within(screen.getByRole("group", { name: "Namespace shop" }))
      .getByTitle(title)
      .closest("[data-warning]")
      ?.getAttribute("data-warning")
  renderMap({
    ...DATA,
    argoCd: null,
    services: [
      ...DATA.services,
      object("Service", "shop", "orphan", {
        spec: { selector: { app: "none" } },
      }),
      object("Service", "shop", "headless", { spec: {} }),
      object("Service", "shop", "external", {
        spec: { externalName: "db.example.test" },
      }),
    ],
    ingresses: [
      ...DATA.ingresses,
      object("Ingress", "shop", "empty", { spec: {} }),
      object("Ingress", "shop", "ghost", {
        spec: { defaultBackend: { service: { name: "missing" } } },
      }),
      object("Ingress", "shop", "behind", {
        spec: { defaultBackend: { service: { name: "orphan" } } },
      }),
    ],
  })
  expect(warning("Service orphan: selects no pods")).toBe("true")
  expect(warning("Service headless: no selector")).toBe("false")
  expect(warning("Service external: ExternalName → db.example.test")).toBe(
    "false",
  )
  expect(warning("Ingress empty: no service backend")).toBe("false")
  expect(warning("Ingress ghost: → missing (service not found)")).toBe("true")
  expect(warning("Ingress behind: → orphan (no pods behind it)")).toBe("true")
})

// Used to verify Pod dots and summary counts. wide has 10 Pods and eight has 8.
const crowded = (): ClusterMapData => {
  const many = (owner: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      pod(`${owner}-${index}`, owner, owner),
    )
  const wide = many("wide", 10)
  // Failing Pods come before name order.
  wide[9] = { ...wide[9], status: "CrashLoopBackOff", ready: "0/1" }
  return {
    ...DATA,
    argoCd: null,
    pods: [...wide, ...many("eight", 8), ...many("slow", 2)],
    workloads: [
      object("Deployment", "shop", "wide", {
        spec: { replicas: 10 },
        status: { readyReplicas: 9, updatedReplicas: 10 },
      }),
      object("Deployment", "shop", "eight", {
        spec: { replicas: 8 },
        status: { readyReplicas: 8, updatedReplicas: 8 },
      }),
      object("Deployment", "shop", "slow", {
        spec: { replicas: 2 },
        status: { readyReplicas: 1, updatedReplicas: 2 },
      }),
    ],
    services: [],
    ingresses: [],
  }
}

it("shows 8 dots and +N for a workload with more than 8 Pods, keeping failing Pods among the dots", () => {
  renderMap(crowded())
  const shop = screen.getByRole("group", { name: "Namespace shop" })
  const row = (name: string) => {
    const found = within(shop)
      .getByTitle(new RegExp(`^Deployment ${name}:`))
      .closest<HTMLElement>("[data-selected]")
    if (!found) throw new Error(name)
    return found
  }
  const dots = (name: string) =>
    within(row(name)).getAllByLabelText(new RegExp(`^Pod ${name}-`))

  expect(dots("wide")).toHaveLength(8)
  expect(dots("wide")[0].getAttribute("aria-label")).toMatch(/^Pod wide-9:/)
  expect(within(row("wide")).getByText("+2")).toBeTruthy()
  // With exactly 8, +N is not shown.
  expect(dots("eight")).toHaveLength(8)
  expect(within(row("eight")).queryByText(/^\+\d+$/)).toBeNull()
})

it("shows the namespace and workload counts and the failing and not ready counts above the map", () => {
  renderMap(crowded())
  expect(screen.getByText("1 namespace · 3 workloads")).toBeTruthy()
  // failing appears in two places: above the map and in the namespace card heading.
  expect(screen.getAllByText("1 failing")).toHaveLength(2)
  expect(screen.getByText("1 not ready")).toBeTruthy()
})

it("says so when filtering leaves nothing", () => {
  renderMap()
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "no-such-name" },
  })
  expect(screen.getByText("No matches")).toBeTruthy()
  expect(screen.queryByRole("group", { name: "Namespace shop" })).toBeNull()
})

// Used to verify reachability. Adds Pods to DATA and passes NetworkPolicies.
function withPolicies(
  pods: MapPod[],
  workloads: MapObject[],
  networkPolicies: MapObject[] = [],
): ClusterMapData {
  return {
    ...DATA,
    argoCd: null,
    namespaces: ["shop", "ops"].map((name) => ({
      kind: "Namespace",
      metadata: {
        name,
        uid: name,
        labels: { "kubernetes.io/metadata.name": name },
      },
    })),
    pods: [...DATA.pods, ...pods],
    workloads: [...DATA.workloads, ...workloads],
    networkPolicies,
  }
}

const reachability = (title: RegExp | string) => {
  fireEvent.click(screen.getByTitle(title))
  return screen.getByRole("complementary", { name: "Selection" })
}

const hostNetworkAgent = (): MapPod => ({
  ...pod("agent-1", "agent", "agent"),
  hostNetwork: true,
})

it("does not decide reachability when there are only Pods using the node network and they are selected by a policy", () => {
  renderMap(
    withPolicies(
      [hostNetworkAgent()],
      [deployment("agent")],
      [
        object("NetworkPolicy", "shop", "deny-agent", {
          spec: {
            podSelector: { matchLabels: { app: "agent" } },
            policyTypes: ["Ingress"],
          },
        }),
      ],
    ),
  )
  expect(
    within(reachability(/^Deployment agent:/)).getByText(
      /Not evaluated for host network pods/,
    ),
  ).toBeTruthy()
})

it("says it is not restricted when no policy selects it, even with only Pods using the node network", () => {
  renderMap(withPolicies([hostNetworkAgent()], [deployment("agent")]))
  const panel = reachability(/^Deployment agent:/)
  expect(
    within(panel).queryByText(/Not evaluated for host network pods/),
  ).toBeNull()
  expect(within(panel).getAllByText("no NetworkPolicy")).toHaveLength(2)
})

it("does not decide reachability when there are no running Pods", () => {
  renderMap(
    withPolicies(
      [
        {
          ...pod("nightly-1", "nightly", "nightly"),
          owner: {
            kind: "Job",
            name: "nightly",
            uid: "Job/shop/nightly",
            controller: true,
          },
          phase: "Succeeded",
          status: "Completed",
          ready: "0/1",
        },
      ],
      [
        object("Job", "shop", "nightly", {
          status: {
            succeeded: 1,
            conditions: [{ type: "Complete", status: "True" }],
          },
        }),
      ],
    ),
  )
  expect(
    within(reachability(/^Job nightly:/)).getByText(/No running pods/),
  ).toBeTruthy()
})

it("shows traffic with other Pods of the same workload on the workload's own row with (its other pods)", () => {
  const panel = (() => {
    renderMap(
      withPolicies(
        [pod("web-2", "web", "web")],
        [],
        [
          // web accepts no traffic from anywhere.
          object("NetworkPolicy", "shop", "deny-web", {
            spec: {
              podSelector: { matchLabels: { app: "web" } },
              policyTypes: ["Ingress"],
            },
          }),
        ],
      ),
    )
    return reachability(/^Deployment web:/)
  })()
  // It appears both outbound (web itself) and inbound (batch and web itself). All of them are
  // blocked, so open the collapsed lists.
  for (const name of ["Show blocked (outbound)", "Show blocked (inbound)"])
    fireEvent.click(within(panel).getByRole("button", { name }))
  expect(
    within(panel).getAllByRole("button", {
      name: /^shop\/web \(its other pods\)/,
    }),
  ).toHaveLength(2)
  expect(
    within(panel).queryByRole("button", {
      name: /^shop\/batch \(its other pods\)/,
    }),
  ).toBeNull()
})

it("prefixes the reason for the blocked side with Other pods: when only some Pods get through", () => {
  const standalone = (
    namespace: string,
    name: string,
    app: string,
  ): MapPod => ({
    ...pod(name, name, app),
    namespace,
    owner: null,
  })
  renderMap(
    withPolicies(
      [
        standalone("shop", "api", "api"),
        standalone("shop", "db", "db"),
        standalone("ops", "tool", "tool"),
      ],
      [],
      [
        // ops receives traffic only from api in shop.
        object("NetworkPolicy", "ops", "from-api", {
          spec: {
            podSelector: {},
            policyTypes: ["Ingress"],
            ingress: [
              {
                from: [
                  {
                    namespaceSelector: {
                      matchLabels: { "kubernetes.io/metadata.name": "shop" },
                    },
                    podSelector: { matchLabels: { app: "api" } },
                  },
                ],
              },
            ],
          },
        }),
      ],
    ),
  )
  // api in shop can reach it, but db cannot.
  const panel = reachability("Namespace shop")
  expect(within(panel).getByText("Allowed for some pods only (1)")).toBeTruthy()
  const entry = within(panel).getByRole("button", { name: /^ops\/tool/ })
  expect(within(entry).getByText(/^Other pods: /)).toBeTruthy()
})

it("shows a triangle mark and a dashed arrow, and appends the reason for the rest, when only some Pods are allowed and the rest cannot be determined", () => {
  renderMap(
    withPolicies(
      [
        pod("mixed-1", "mixed", "api"),
        // For a Pod using the node network, it cannot be determined whether it can communicate with
        // peers selected by policies.
        { ...pod("mixed-2", "mixed", "api"), hostNetwork: true },
        { ...pod("tool", "tool", "tool"), namespace: "ops", owner: null },
      ],
      [deployment("mixed")],
      [
        // ops receives traffic only from api in shop.
        object("NetworkPolicy", "ops", "from-api", {
          spec: {
            podSelector: {},
            policyTypes: ["Ingress"],
            ingress: [
              {
                from: [
                  {
                    namespaceSelector: {
                      matchLabels: { "kubernetes.io/metadata.name": "shop" },
                    },
                    podSelector: { matchLabels: { app: "api" } },
                  },
                ],
              },
            ],
          },
        }),
      ],
    ),
  )
  const panel = reachability(/^Deployment mixed:/)
  expect(within(panel).getByText("Allowed for some pods only (1)")).toBeTruthy()
  expect(within(panel).queryByText(/^Cannot tell/)).toBeNull()
  const ops = screen.getByRole("group", { name: "Namespace ops" })
  const mark = within(ops).getByTitle(/^To this: /)
  expect(mark.querySelector("[data-state]")?.getAttribute("data-state")).toBe(
    "partial",
  )
  expect(mark.getAttribute("title")).toMatch(
    /^To this: allowed for some pods only, on .+ \(ops\/from-api\); other pods: host network pod$/,
  )
  // The policy allows part of it, so draw a dashed arrow.
  const arrows = document.querySelectorAll("svg path[marker-end]")
  expect(arrows).toHaveLength(1)
  expect(arrows[0].getAttribute("stroke-dasharray")).toBe("4 3")
})

it("collapses blocked peers with a count, lists up to 40 when opened, and opens the rest with a button (42 for batch and 41 Pods)", () => {
  const standalone = (index: number): MapPod => {
    const name = `p-${String(index).padStart(2, "0")}`
    return { ...pod(name, name, name), namespace: "ops", owner: null }
  }
  renderMap(
    withPolicies(
      Array.from({ length: 41 }, (_, index) => standalone(index)),
      [],
      [
        // web accepts no traffic from anywhere.
        object("NetworkPolicy", "shop", "deny-web", {
          spec: {
            podSelector: { matchLabels: { app: "web" } },
            policyTypes: ["Ingress"],
          },
        }),
      ],
    ),
  )
  const panel = reachability(/^Deployment web:/)
  expect(within(panel).getByText("Blocked (42)")).toBeTruthy()
  const blocked = () =>
    within(panel).queryAllByRole("button", {
      name: /^(ops\/p-\d\d|shop\/batch)/,
    })
  expect(blocked()).toHaveLength(0)
  const show = within(panel).getByRole("button", {
    name: "Show blocked (inbound)",
  })
  expect(show.getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(show)
  expect(show.getAttribute("aria-expanded")).toBe("true")
  expect(blocked()).toHaveLength(40)
  fireEvent.click(
    within(panel).getByRole("button", {
      name: "Show 2 more: blocked (inbound)",
    }),
  )
  expect(blocked()).toHaveLength(42)
  // The reason can be opened even for peers from the 41st on.
  const [last] = within(panel)
    .getAllByRole("button", { name: /^Why: / })
    .slice(-1)
  if (!last) throw new Error("no Why button")
  expect(last.getAttribute("aria-label")).toBe("Why: shop/batch (inbound)")
  fireEvent.click(last)
  expect(within(panel).getByText("Example: batch-1 to web-1")).toBeTruthy()
  expect(
    within(panel).getByText(
      "This policy has no ingress rules, so it allows nothing.",
    ),
  ).toBeTruthy()
  // It does not get mixed up with the operation of selecting a peer.
  expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("web")
  fireEvent.click(
    within(panel).getByRole("button", {
      name: "Show fewer: blocked (inbound)",
    }),
  )
  expect(blocked()).toHaveLength(40)
})
