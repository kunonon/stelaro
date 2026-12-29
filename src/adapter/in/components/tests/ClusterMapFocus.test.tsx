import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { type ComponentProps, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { StatefulClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapObject } from "@/domain/cluster-map"
import { type MapFilter, NO_MAP_FILTER } from "@/domain/map-filter"
import type { MapTarget } from "@/domain/map-locate"
import { data, mapPod } from "@/domain/tests/cluster-map-data"
import type { ZoneState } from "@/domain/zones"

afterEach(cleanup)

const deployment = (name: string, namespace = "shop"): MapObject => ({
  kind: "Deployment",
  metadata: { name, namespace, uid: `deploy-${name}` },
  spec: { replicas: 1 },
  status: { readyReplicas: 1, replicas: 1, updatedReplicas: 1 },
})
const pods = (name: string, nodes: string[], namespace = "shop") =>
  nodes.map((node, at) =>
    mapPod(namespace, `${name}-${at}`, {
      labels: { app: name, tier: "x" },
      owner: { kind: "Deployment", name, uid: `deploy-${name}` },
      node,
    }),
  )
const service = (
  name: string,
  selector: Record<string, string>,
): MapObject => ({
  kind: "Service",
  metadata: { name, namespace: "shop", uid: `svc-${name}` },
  spec: { selector, ports: [{ port: 80 }] },
})
// api accepts only web. other is unrelated to both.
const MAP = data({
  namespaces: ["ops", "shop"].map((name) => ({
    kind: "Namespace",
    metadata: { name, uid: `ns-${name}` },
  })),
  workloads: ["api", "other", "web"].map((name) => deployment(name)),
  pods: [
    ...pods("api", ["n1", "n2"]),
    ...pods("other", ["n2"]),
    ...pods("web", ["n1", "n1"]),
    mapPod("ops", "tool", { node: "n2" }),
  ],
  services: [service("web", { app: "web" }), service("both", { tier: "x" })],
  networkPolicies: [
    {
      kind: "NetworkPolicy",
      metadata: { name: "api", namespace: "shop", uid: "np" },
      spec: {
        podSelector: { matchLabels: { app: "api" } },
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
      },
    },
  ],
})

type Props = Partial<ComponentProps<typeof StatefulClusterMap>>
const view = (map: ClusterMapData | null, props: Props = {}) => (
  <StatefulClusterMap
    data={map}
    loading={false}
    progress={null}
    reading={false}
    error=""
    onRefresh={() => {}}
    onOpen={() => {}}
    onShowNamespace={() => {}}
    {...props}
  />
)
const target = (
  kind: string,
  name: string,
  extra: Partial<MapTarget> = {},
): MapTarget => ({
  group: "",
  kind,
  name,
  namespace: "shop",
  uid: "",
  ...extra,
})
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const row = (name: string) =>
  button(new RegExp(`^(deploy|pod) ?${name}$`)).closest("[data-dimmed]")
const rows = () =>
  screen
    .getAllByRole("button", { name: /^(deploy|pod) ?(api|other|web|tool)$/ })
    .map((entry) => entry.textContent?.replace(/^(deploy|pod)/, ""))
const selection = () =>
  within(screen.getByRole("complementary", { name: "Selection" }))
const canvas = () => screen.getByRole("region", { name: "Map canvas" })

it("asks without changing the scope when something outside it is requested, selects it once in scope, and withdraws on switching to another scope", async () => {
  const shop = target("Deployment", "web", { group: "apps" })
  const scoped = (scope: string) => ({
    ...MAP,
    scope,
    pods: MAP.pods.filter((pod) => pod.namespace === scope),
    workloads: scope === "shop" ? MAP.workloads : [],
    services: [],
  })
  const onScopeChange = vi.fn()
  const props = { scope: "ops", onScopeChange, target: shop }
  const { rerender } = render(view(scoped("ops"), props))
  screen.getByText(
    "Deployment web is in namespace shop, but the map shows only namespace ops.",
  )
  const show = button("Show shop")
  await waitFor(() => expect(document.activeElement).toBe(show))
  // The reason for asking is read even if only focus moves.
  for (const answer of [show, button("Show all namespaces")])
    expect(
      document.getElementById(answer.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toMatch(/^Deployment web is in namespace shop/)
  fireEvent.click(button("Show all namespaces"))
  expect(onScopeChange).toHaveBeenLastCalledWith(null)
  fireEvent.click(show)
  expect(onScopeChange).toHaveBeenLastCalledWith("shop")

  // Do not select until the new scope has finished reading.
  rerender(view(null, { ...props, scope: "shop", loading: true }))
  expect(screen.queryByText(/is in namespace shop/)).toBeNull()
  rerender(view(scoped("shop"), { ...props, scope: "shop" }))
  const heading = selection().getByRole("heading", { name: "web" })
  await waitFor(() => expect(document.activeElement).toBe(heading))

  cleanup()
  const second = render(view(scoped("ops"), { ...props, canShowAll: false }))
  expect(
    screen.queryByRole("button", { name: "Show all namespaces" }),
  ).toBeNull()
  second.rerender(view(null, { ...props, scope: "dev", loading: true }))
  second.rerender(view(scoped("ops"), { ...props, scope: "ops" }))
  expect(screen.queryByText(/is in namespace shop/)).toBeNull()
})

it("selects a Service bound to one workload, and for several highlights the rows and says so without selecting", async () => {
  const { rerender } = render(view(MAP, { target: target("Service", "web") }))
  selection().getByRole("heading", { name: "web" })
  rerender(view(MAP, { target: target("Service", "both") }))
  screen.getByText(
    "Service both leads to 3 workloads, so none of them is selected. Its rows are outlined.",
  )
  expect(screen.queryByRole("complementary", { name: "Selection" })).toBeNull()
  const marked = document.querySelectorAll('[data-marked="true"]')
  expect(marked).toHaveLength(3)
  await waitFor(() =>
    expect(document.activeElement).toBe(marked[0].querySelector("button")),
  )
  expect(
    [...marked].map((entry) =>
      entry.querySelector("button")?.getAttribute("aria-current"),
    ),
  ).toEqual(["true", "true", "true"])
  // Selecting something else removes the outline and the notice.
  fireEvent.click(button(/^deploy ?api$/))
  expect(document.querySelectorAll('[data-marked="true"]')).toHaveLength(0)
  expect(screen.queryByText(/leads to 3 workloads/)).toBeNull()
})

// Map with a filter in effect, where pressing Ask requests web.
function Asked() {
  const [filter, setFilter] = useState<MapFilter>({
    ...NO_MAP_FILTER,
    text: "tool",
    impactNode: "n1",
  })
  const [asked, setAsked] = useState<MapTarget | null>(null)
  return (
    <>
      <button
        type="button"
        onClick={() => setAsked(target("Deployment", "web", { group: "apps" }))}
      >
        Ask
      </button>
      {view(MAP, { filter, onFilterChange: setFilter, target: asked })}
    </>
  )
}

it("shows what was requested even when the filter hides it, without removing Node impact", () => {
  render(<Asked />)
  expect(rows()).toEqual(["tool"])
  fireEvent.click(button("Ask"))
  expect(rows()).toEqual(["tool", "api", "other", "web"])
  selection().getByRole("heading", { name: "web" })
  button("Remove filter Node impact: n1")
})

it("keeps only peers with Show only related, and restores zoom and position with Show all", () => {
  render(view(MAP))
  fireEvent.click(button("Zoom in"))
  const zoom = screen.getByText(/^\d+%$/).textContent
  canvas().scrollLeft = 120
  canvas().scrollTop = 80
  fireEvent.click(button(/^deploy ?api$/))
  fireEvent.click(button("Show only related"))
  expect(rows()).toEqual(["api", "web"])
  button("Remove filter Related to: api")
  expect(button("Fit to screen").getAttribute("aria-pressed")).toBe("true")
  screen.getByText(/^This can reach any workload, unless .*\(2 hidden\)\.$/)

  // Selecting something else while kept turns it into a button that narrows again with that target.
  fireEvent.click(button(/^deploy ?web$/))
  button("Show only related")
  fireEvent.click(button(/^deploy ?api$/))
  canvas().scrollLeft = 0
  canvas().scrollTop = 0
  fireEvent.click(button("Show all"))
  expect(rows()).toEqual(["tool", "api", "other", "web"])
  expect(screen.getByText(/^\d+%$/).textContent).toBe(zoom)
  expect([canvas().scrollLeft, canvas().scrollTop]).toEqual([120, 80])

  // Removing it with the chip's × also restores.
  fireEvent.click(button("Show only related"))
  canvas().scrollTop = 0
  fireEvent.click(button("Remove filter Related to: api"))
  expect(canvas().scrollTop).toBe(80)
})

it("disables the button when related peers cannot be decided, and removes the filter and says so if the target disappears while kept", () => {
  const { rerender } = render(view({ ...MAP, truncated: ["NetworkPolicy"] }))
  fireEvent.click(button(/^deploy ?api$/))
  const related = button("Show only related")
  expect(related.getAttribute("aria-disabled")).toBe("true")
  screen.getByText(
    "Can't be determined, because not all of these could be read: NetworkPolicy",
  )

  rerender(view(MAP))
  fireEvent.click(button("Show only related"))
  expect(rows()).toEqual(["api", "web"])
  // Once it cannot be read, which rows to keep cannot be decided.
  rerender(view({ ...MAP, truncated: ["NetworkPolicy"] }))
  expect(rows()).toHaveLength(4)
  screen.getByText(/^Showing everything again: what is related to api can't/)
  fireEvent.click(button("Dismiss"))

  rerender(view(MAP))
  fireEvent.click(button("Show only related"))
  rerender(
    view({
      ...MAP,
      workloads: MAP.workloads.filter(
        ({ metadata }) => metadata.name !== "api",
      ),
      pods: MAP.pods.filter(({ name }) => !name.startsWith("api")),
    }),
  )
  expect(rows()).toEqual(["tool", "other", "web"])
  screen.getByText("api is no longer on the map, so everything is shown again.")
})

it("dims, without hiding, rows and dots with no Pod on the Node chosen in Node impact", () => {
  render(view(MAP, { filter: { ...NO_MAP_FILTER, impactNode: "n1" } }))
  const dimmed = (name: string) => row(name)?.getAttribute("data-dimmed")
  expect(["api", "other", "web", "tool"].map(dimmed)).toEqual([
    "false",
    "true",
    "false",
    "true",
  ])
  const dot = (name: RegExp) => button(name).getAttribute("data-dimmed")
  expect(dot(/^Pod api-0:/)).toBe("false")
  expect(dot(/^Pod api-1:/)).toBe("true")
  // Do not dim the selected one.
  fireEvent.click(button(/^deploy ?other$/))
  expect(dimmed("other")).toBe("false")
})

it("does not dim highlighted rows even under Node impact", () => {
  render(
    view(MAP, {
      filter: { ...NO_MAP_FILTER, impactNode: "n1" },
      target: target("Service", "both"),
    }),
  )
  const marked = [...document.querySelectorAll('[data-marked="true"]')]
  expect(marked.map((entry) => entry.getAttribute("data-dimmed"))).toEqual([
    "false",
    "false",
    "false",
  ])
})

it("dims nothing when no drawn row matches the Node", () => {
  render(view(MAP, { filter: { ...NO_MAP_FILTER, impactNode: "gone" } }))
  expect(document.querySelectorAll('[data-dimmed="true"]')).toHaveLength(0)
})

it("does not apply the zone filter until reading finishes, reports the number undecided, and removes it with the reason when it turns out unusable", () => {
  const oneZone = { ...NO_MAP_FILTER, oneZone: true }
  const read = (zones: Record<string, string>): ZoneState => ({
    kind: "read",
    zones: new Map(Object.entries(zones)),
  })
  const onFilterChange = vi.fn()
  const props = (zones: ZoneState) => ({
    filter: oneZone,
    onFilterChange,
    zones,
  })
  const { rerender } = render(view(MAP, props({ kind: "reading" })))
  expect(rows()).toHaveLength(4)
  screen.getByText("Checking zones…")

  rerender(view(MAP, props(read({ n1: "a", n2: "b" }))))
  expect(rows()).toEqual(["web"])
  rerender(view(MAP, props(read({ n1: "", n2: "b", n3: "c" }))))
  expect(screen.queryByRole("button", { name: /^deploy/ })).toBeNull()
  screen.getByText(
    "Cannot tell for 2 workloads (hidden): a Node has no zone label.",
  )
  expect(onFilterChange).not.toHaveBeenCalled()

  rerender(view(MAP, props({ kind: "unread", reason: "nodes is forbidden" })))
  expect(onFilterChange).toHaveBeenCalledWith(NO_MAP_FILTER)
  screen.getByText(
    'Turned off "Only in one zone". Zones can\'t be determined: nodes is forbidden.',
  )
})

it("selects the target from a result line while keeping the result, and moves focus to the heading", () => {
  render(
    view(MAP, {
      result: {
        id: "1",
        title: "Changes",
        content: (_, model, show) => (
          <button
            type="button"
            onClick={() => show(target("Deployment", "web", { group: "apps" }))}
          >
            {model.namespaces.length} namespaces
          </button>
        ),
      },
    }),
  )
  const link = button("2 namespaces")
  link.focus()
  fireEvent.click(link)
  expect(document.activeElement).toBe(
    selection().getByRole("heading", { name: "web" }),
  )
  fireEvent.click(button("Back to Changes"))
  expect(document.activeElement?.textContent).toBe("Changes")
})

// both is bound to api, which is not ready, and to web, which is healthy.
function PartlyHidden() {
  const [filter, setFilter] = useState<MapFilter>({
    ...NO_MAP_FILTER,
    problemsOnly: true,
  })
  const map = {
    ...MAP,
    workloads: MAP.workloads.map((entry) =>
      entry.metadata.name === "api"
        ? { ...entry, status: { readyReplicas: 0, replicas: 1 } }
        : entry,
    ),
  }
  const [asked, setAsked] = useState<MapTarget | null>(null)
  return (
    <>
      <button type="button" onClick={() => setAsked(target("Service", "both"))}>
        Ask
      </button>
      {view(map, { filter, onFilterChange: setFilter, target: asked })}
    </>
  )
}

it("removes the filter and shows everything even when only some rows to highlight are hidden", () => {
  render(<PartlyHidden />)
  expect(rows()).toEqual(["api"])
  fireEvent.click(button("Ask"))
  expect(document.querySelectorAll('[data-marked="true"]')).toHaveLength(3)
  expect(button("Problems only").getAttribute("aria-pressed")).toBe("false")
})

it("moves focus to the map when the notice is dismissed, and to the notice when reporting that it is not on the map", async () => {
  render(view(MAP, { target: target("Service", "gone") }))
  const notice = screen.getByText(/^Service gone is not on this map\./)
  const dismiss = button("Dismiss")
  await waitFor(() => expect(document.activeElement).toBe(dismiss))
  expect(dismiss.getAttribute("aria-describedby")).toBe(notice.id)
  fireEvent.click(dismiss)
  expect(screen.queryByText(/is not on this map/)).toBeNull()
  expect(document.activeElement).toBe(canvas())
})

it("dims everything when all drawn rows are outside the Node whose impact is being viewed", () => {
  render(
    view(MAP, {
      filter: { ...NO_MAP_FILTER, text: "other", impactNode: "n1" },
    }),
  )
  expect(rows()).toEqual(["other"])
  expect(row("other")?.getAttribute("data-dimmed")).toBe("true")
})

it("can also narrow to the selection and its related peers from the Filter menu", async () => {
  render(
    view(MAP, {
      filterEntries: [{ id: "node", label: "Node", select: () => {} }],
    }),
  )
  const item = async () => {
    fireEvent.click(button("Filter"))
    return screen.findByRole("menuitem", { name: /^Only related to selection/ })
  }
  const blocked = await item()
  expect(blocked.getAttribute("aria-disabled")).toBe("true")
  expect(blocked.textContent).toContain("Select a workload or an application")
  fireEvent.keyDown(blocked, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull())
  fireEvent.click(button(/^deploy ?api$/))
  fireEvent.click(await item())
  expect(rows()).toEqual(["api", "web"])
})

it("says that a NetworkPolicy selecting nothing selects no workload", () => {
  render(
    view(
      {
        ...MAP,
        networkPolicies: [
          {
            kind: "NetworkPolicy",
            metadata: { name: "idle", namespace: "shop", uid: "np-idle" },
            spec: { podSelector: { matchLabels: { app: "none" } } },
          },
        ],
      },
      { target: target("NetworkPolicy", "idle") },
    ),
  )
  screen.getByText(
    "NetworkPolicy idle selects no workload on this map. Its row is outlined.",
  )
})

it("clears the earlier selection and shows again at the new place when a re-read removes the target and changes the layout, but not after the map was moved", async () => {
  const asked = target("Service", "web")
  const later: ClusterMapData = {
    ...MAP,
    // A column is added on the left, and web no longer selects any workload.
    namespaces: [
      ...["aaa", "bbb", "ccc"].map((name) => ({
        kind: "Namespace",
        metadata: { name, uid: `ns-${name}` },
      })),
      ...MAP.namespaces,
    ],
    pods: [
      ...["aaa", "bbb", "ccc"].flatMap((name) => pods(name, ["n1"], name)),
      ...MAP.pods,
    ],
    services: [service("web", { app: "none" })],
  }
  const { rerender } = render(view(MAP, { target: asked }))
  selection().getByRole("heading", { name: "web" })
  const before = [canvas().scrollLeft, canvas().scrollTop]
  rerender(view(MAP, { target: asked, reading: true }))
  rerender(view(later, { target: asked }))
  expect(screen.queryByRole("complementary", { name: "Selection" })).toBeNull()
  const marked = document.querySelector('[data-marked="true"] button')
  expect(marked?.textContent).toContain("web")
  expect([canvas().scrollLeft, canvas().scrollTop]).not.toEqual(before)
  await waitFor(() => expect(document.activeElement).toBe(marked))

  // Later background re-reads do not move it.
  canvas().scrollLeft = 7
  rerender(view(later, { target: asked, reading: true }))
  rerender(view(MAP, { target: asked }))
  expect(canvas().scrollLeft).toBe(7)

  cleanup()
  const second = render(view(MAP, { target: asked }))
  second.rerender(view(MAP, { target: asked, reading: true }))
  fireEvent.wheel(canvas())
  canvas().scrollLeft = 7
  second.rerender(view(later, { target: asked }))
  expect(canvas().scrollLeft).toBe(7)
})

it("moves to the notice only after the re-read that follows the request, even if absent from the old map, and keeps the notice through background re-reads", async () => {
  const asked = target("Service", "gone")
  const { rerender } = render(view(MAP, { target: asked }))
  rerender(view(MAP, { target: asked, reading: true }))
  expect(screen.queryByText(/is not on this map/)).toBeNull()
  rerender(view(MAP, { target: asked }))
  screen.getByText(/^Service gone is not on this map/)
  await waitFor(() =>
    expect(
      document.activeElement?.closest('[data-slot="map-notice"]'),
    ).not.toBeNull(),
  )
  rerender(view(MAP, { target: asked, reading: true }))
  screen.getByText(/^Service gone is not on this map/)
})
