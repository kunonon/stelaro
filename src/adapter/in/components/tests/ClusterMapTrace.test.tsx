import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapObject, MapPod } from "@/domain/cluster-map"
import { mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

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

const pod = (name: string, owner: string): MapPod =>
  mapPod("shop", name, {
    labels: { app: owner },
    owner: {
      kind: "Deployment",
      name: owner,
      uid: `Deployment/shop/${owner}`,
      controller: true,
    },
    node: null,
  })

const tool = (name: string): MapPod => ({
  ...mapPod("ops", name, { labels: { app: "tool" }, owner: null, node: null }),
})

// web can reach every peer (api and db in shop, and one arrow gathered to the ops card) and accepts
// only from api.
const DATA: ClusterMapData = {
  namespaces: [],
  pods: [
    pod("web-1", "web"),
    pod("api-1", "api"),
    pod("db-1", "db"),
    tool("tool-1"),
    tool("tool-2"),
  ],
  workloads: ["web", "api", "db"].map((name) =>
    object("Deployment", "shop", name, {
      spec: { replicas: 1 },
      status: { readyReplicas: 1 },
    }),
  ),
  services: [],
  ingresses: [],
  networkPolicies: [
    object("NetworkPolicy", "shop", "web-egress", {
      spec: {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Egress"],
        egress: [{ to: [{ namespaceSelector: {} }] }],
      },
    }),
    object("NetworkPolicy", "shop", "web-ingress", {
      spec: {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "api" } } }] }],
      },
    }),
  ],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
  argoCd: null,
}

// select is the button of the row to select. The default is web in shop.
function renderMap(
  data: ClusterMapData = DATA,
  select: () => HTMLElement = () => screen.getByTitle(/^Deployment web:/),
) {
  render(
    <ClusterMap
      data={data}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )
  fireEvent.click(select())
}

// How each arrow is emphasized. null if not emphasized.
const traced = () =>
  Object.fromEntries(
    [...document.querySelectorAll("g[data-edge]")].map((edge) => [
      edge.getAttribute("data-edge"),
      edge.getAttribute("data-traced"),
    ]),
  )
const tracedOnly = (...parts: string[]) =>
  Object.entries(traced()).every(
    ([edge, state]) =>
      state === (parts.some((part) => edge.includes(part)) ? "true" : "false"),
  )
const row = (title: RegExp) => {
  // A row for a standalone Pod has the same title on the row name and the Pod dot. Both are in the
  // same row.
  const [first] = screen.getAllByTitle(title)
  const found = first.closest("[data-dimmed]")
  if (!found) throw new Error("row is missing")
  return found
}

it("the arrows are 3 outgoing (one to the ops card) and 1 incoming", () => {
  renderMap()
  expect(Object.keys(traced()).sort()).toEqual(
    [
      "in/Deployment/shop/api",
      "out/Deployment/shop/api",
      "out/Deployment/shop/db",
      "out/ns/ops",
    ].sort(),
  )
  // With nothing hovered, none is emphasized or dimmed.
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("thickens both directions of arrows to a hovered map row and dims the others, restoring on leave", () => {
  renderMap()
  fireEvent.pointerEnter(row(/^Deployment api:/))
  expect(tracedOnly("shop/api")).toBe(true)
  const strong = document.querySelector(
    'g[data-edge="out/Deployment/shop/api"] path',
  )
  expect(strong?.getAttribute("stroke-width")).toBe("3")
  // Arrow elements keep their order and are not recreated (moving them restarts the dot animation
  // and puts dots out of step on the bundled trunk).
  fireEvent.pointerLeave(row(/^Deployment api:/))
  const before = [...document.querySelectorAll("g[data-edge]")]
  fireEvent.pointerEnter(row(/^Deployment db:/))
  const after = [...document.querySelectorAll("g[data-edge]")]
  expect(after).toHaveLength(before.length)
  for (const [index, edge] of after.entries()) expect(edge).toBe(before[index])
  fireEvent.pointerLeave(row(/^Deployment db:/))
  fireEvent.pointerEnter(row(/^Deployment api:/))
  fireEvent.pointerLeave(row(/^Deployment api:/))
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("emphasizes only the one arrow of that direction when a peer in the right panel is hovered", () => {
  renderMap()
  // api appears in both Outbound and Inbound. Outbound is first.
  const [outbound, inbound] = screen.getAllByRole("button", {
    name: /^shop\/api/,
  })
  fireEvent.pointerEnter(outbound)
  expect(traced()["out/Deployment/shop/api"]).toBe("true")
  expect(traced()["in/Deployment/shop/api"]).toBe("false")
  fireEvent.pointerLeave(outbound)
  fireEvent.pointerEnter(inbound)
  expect(traced()["in/Deployment/shop/api"]).toBe("true")
  expect(traced()["out/Deployment/shop/api"]).toBe("false")
})

it("also emphasizes when a row button is focused by keyboard, and restores when focus leaves", () => {
  renderMap()
  const button = screen.getByTitle(/^Deployment db:/)
  fireEvent.focus(button)
  expect(tracedOnly("shop/db")).toBe(true)
  fireEvent.blur(button)
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("emphasizes an arrow gathered to a card when either a row or the heading of that namespace is hovered", () => {
  renderMap()
  fireEvent.pointerEnter(row(/tool-1/))
  expect(tracedOnly("ns/ops")).toBe(true)
  fireEvent.pointerLeave(row(/tool-1/))
  const header = screen.getByTitle("Namespace ops")
  fireEvent.pointerEnter(header)
  expect(tracedOnly("ns/ops")).toBe(true)
  // The shop heading emphasizes arrows to shop rows (there is no arrow to the selected web itself).
  fireEvent.pointerLeave(header)
  fireEvent.pointerEnter(screen.getByTitle("Namespace shop"))
  expect(tracedOnly("shop/api", "shop/db")).toBe(true)
})

it("stops emphasizing on reselection while hovering (no leave notification comes from the recreated item)", () => {
  renderMap()
  const [outbound] = screen.getAllByRole("button", { name: /^shop\/api/ })
  fireEvent.pointerEnter(outbound)
  expect(traced()["out/Deployment/shop/api"]).toBe("true")
  // Pressing api in the panel selects api and recreates the panel, so no leave notification arrives
  // from the hovered item.
  fireEvent.click(outbound)
  // Reselect web without using the mouse. api is a peer of web again, but the earlier hover does
  // not emphasize it.
  fireEvent.click(screen.getByTitle(/^Deployment web:/))
  expect(traced()["out/Deployment/shop/api"]).toBeNull()
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("draws incoming dots on the same line from the selected side in reverse (dots align on the bundled trunk)", () => {
  renderMap()
  const numbers = (d: string | null | undefined) =>
    (d?.match(/-?[\d.]+/g) ?? []).map(Number)
  for (const [edge, reverse] of [
    ["in/Deployment/shop/api", "true"],
    ["out/Deployment/shop/api", "false"],
  ]) {
    const [line, dots] = document.querySelectorAll(
      `g[data-edge="${edge}"] path`,
    )
    expect(dots.getAttribute("data-reverse")).toBe(reverse)
    const lineAt = numbers(line.getAttribute("d"))
    const dotsAt = numbers(dots.getAttribute("d"))
    if (reverse === "true") {
      expect(dotsAt.slice(0, 2)).toEqual(lineAt.slice(-2))
      expect(dotsAt.slice(-2)).toEqual(lineAt.slice(0, 2))
    } else {
      expect(dotsAt).toEqual(lineAt)
    }
  }
})

// web and api in shop have Services with front in their names. Filtering by front hides the db and
// ops rows.
const front = (app: string) =>
  object("Service", "shop", `front-${app}`, {
    spec: { selector: { app } },
  })

it("does not dim drawn arrows when hovering a peer hidden by the filter", () => {
  renderMap({ ...DATA, services: [front("web"), front("api")] })
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "front" },
  })
  // Only the 2 arrows to api are drawn.
  expect(Object.keys(traced()).sort()).toEqual([
    "in/Deployment/shop/api",
    "out/Deployment/shop/api",
  ])
  // The hidden db is also listed in the right panel.
  const [db] = screen.getAllByRole("button", { name: /^shop\/db/ })
  fireEvent.pointerEnter(db)
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("does not emphasize when a hovered row is hidden by the filter and reappears (no leave notification arrives on hiding)", () => {
  renderMap({ ...DATA, services: [front("web"), front("api")] })
  fireEvent.pointerEnter(row(/^Deployment db:/))
  expect(tracedOnly("shop/db")).toBe(true)
  const filter = screen.getByRole("textbox", { name: "Filter map" })
  fireEvent.change(filter, { target: { value: "front" } })
  fireEvent.change(filter, { target: { value: "" } })
  expect(Object.values(traced()).every((state) => state === null)).toBe(true)
})

it("recreates all arrows when the drawn arrows change (starts the dot animations together and aligns them on the bundled trunk)", () => {
  renderMap({ ...DATA, services: [front("web"), front("api")] })
  const api = () =>
    document.querySelector('g[data-edge="out/Deployment/shop/api"]')
  const before = api()
  // Hovering alone does not recreate them.
  fireEvent.pointerEnter(row(/^Deployment db:/))
  expect(api()).toBe(before)
  // When the filter removes the arrows to db and ops, the remaining arrow to api is recreated too.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "front" },
  })
  expect(api()).toBeTruthy()
  expect(api()).not.toBe(before)
})

it("emphasizes only arrows to rows remaining in the card from a namespace heading when arranged by Application", () => {
  renderMap({
    ...DATA,
    // Only api is managed by the Application shop-api.
    argoCd: {
      applications: [
        object("Application", "argocd", "shop-api", {
          spec: { destination: { server: "https://kubernetes.default.svc" } },
          status: {
            resources: [
              {
                group: "apps",
                kind: "Deployment",
                namespace: "shop",
                name: "api",
              },
            ],
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "By application" }))
  // The api row moved to the Application card.
  expect(
    within(
      screen.getByRole("group", { name: "Application shop-api" }),
    ).getByText("api"),
  ).toBeTruthy()
  fireEvent.pointerEnter(screen.getByTitle("Namespace shop"))
  expect(tracedOnly("shop/db")).toBe(true)
})

// Corner points (x) of the rounded-corner Q commands in d.
const cornersOf = (d: string | null | undefined) =>
  [...(d ?? "").matchAll(/Q (-?[\d.]+) (-?[\d.]+)/g)].map((match) =>
    Number(match[1]),
  )

it("routes arrows to targets two or more columns away along the same path per direction, separating outgoing and incoming paths", () => {
  // Lay out 30 single-row namespaces in 3 columns. The Pod in ns-00 can communicate both ways with
  // every peer.
  const names = Array.from(
    { length: 30 },
    (_, index) => `ns-${String(index).padStart(2, "0")}`,
  )
  renderMap(
    {
      ...DATA,
      pods: names.map((namespace) =>
        mapPod(namespace, `p-${namespace}`, {
          labels: { app: "p" },
          owner: null,
          node: null,
        }),
      ),
      workloads: [],
      networkPolicies: [
        object("NetworkPolicy", "ns-00", "all", {
          spec: {
            podSelector: {},
            policyTypes: ["Ingress", "Egress"],
            ingress: [{ from: [{ namespaceSelector: {} }] }],
            egress: [{ to: [{ namespaceSelector: {} }] }],
          },
        }),
      ],
    },
    () => {
      const [button] = within(
        screen.getByRole("group", { name: "Namespace ns-00" }),
      ).getAllByTitle(/p-ns-00/)
      return button
    },
  )
  const routed = (direction: string) =>
    [...document.querySelectorAll(`g[data-edge^="${direction}/"]`)]
      .map((edge) => cornersOf(edge.querySelector("path")?.getAttribute("d")))
      .filter((corners) => corners.length > 0)
  const out = routed("out")
  const incoming = routed("in")
  // There are several arrows to distant columns in both directions.
  expect(out.length).toBeGreaterThan(3)
  expect(incoming.length).toBe(out.length)
  // Outgoing arrows travel vertically at the same position between the columns to the right of
  // ns-00 (first corner).
  const outLanes = new Set(out.map((corners) => corners[0]))
  expect(outLanes.size).toBe(1)
  // Incoming arrows travel vertically at the same position between the columns to the right of
  // ns-00 and enter (last corner).
  const inLanes = new Set(
    incoming.map((corners) => corners[corners.length - 1]),
  )
  expect(inLanes.size).toBe(1)
  // The outgoing and incoming routes are 6px apart.
  expect([...outLanes][0] - [...inLanes][0]).toBe(6)
})
