import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ChangesResult } from "@/adapter/in/components/map/ChangesResult"
import { NodeImpactResult } from "@/adapter/in/components/map/NodeImpactResult"
import { buildClusterMap, type ClusterMapData } from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const crash = { status: "CrashLoopBackOff", ready: "0/1" }
const changes = (before: ClusterMapData, after: ClusterMapData) => {
  const onShow = vi.fn()
  render(
    <ChangesResult
      baseline={before}
      since="14:03:12"
      data={after}
      model={buildClusterMap(after)}
      onShow={onShow}
    />,
  )
  return onShow
}

it("lists changes with before and after values and collapses earlier failures. Vanished items cannot be pressed", () => {
  const pod = (name: string, extra = {}) => mapPod("shop", name, extra)
  const onShow = changes(
    data({ pods: [pod("web"), pod("old"), pod("bad", crash)] }),
    data({ pods: [pod("web", crash), pod("bad", crash)] }),
  )
  screen.getByText("Compared with 14:03:12")
  screen.getByText("New problems (1)")
  // web, and old, which disappeared.
  expect(screen.getAllByText("Before: Running 1/1 (ok)")).toHaveLength(2)
  screen.getByText("Now: CrashLoopBackOff 0/1 (failing)")
  fireEvent.click(screen.getByRole("button", { name: "Pod web in shop" }))
  expect(onShow).toHaveBeenCalledWith({
    group: "",
    kind: "Pod",
    namespace: "shop",
    name: "web",
    uid: "Pod/shop/web",
  })
  screen.getByText("Removed (1)")
  expect(screen.queryByRole("button", { name: "Pod old in shop" })).toBeNull()
  expect(screen.queryByText(/Pod bad/)).toBeNull()
  fireEvent.click(
    screen.getByRole("button", {
      name: "Show problems since before the baseline",
    }),
  )
  screen.getByRole("button", { name: "Pod bad in shop" })
})

it("does not compare if the scopes differ, names kinds that could not be read, and does not assert there are no changes", () => {
  changes(data({ scope: "shop" }), data({}))
  screen.getByText(
    "Can't compare: the baseline from 14:03:12 covers namespace shop, and the map now shows all namespaces.",
  )
  cleanup()
  changes(
    data({}),
    data({ failed: [{ kind: "Service", reason: "no", partial: false }] }),
  )
  screen.getByText(/could be read both times: Service\.$/)
  screen.getByText("No changes in what was compared")
  cleanup()
  changes(data({}), data({}))
  screen.getByText("No changes since then")
})

it("lists the impact of a chosen Node, stating the range and what was not judged, and lists nothing if not all Pods could be read", () => {
  const map = data({
    scope: "shop",
    pods: [mapPod("shop", "web", { node: "n1" })],
  })
  const onNodeChange = vi.fn()
  const show = (data: ClusterMapData, node: string) =>
    render(
      <NodeImpactResult
        data={data}
        model={buildClusterMap(data)}
        node={node}
        nodeCount={null}
        onNodeChange={onNodeChange}
        onShow={() => {}}
      />,
    )
  show(map, "")
  screen.getByText("Only workloads in shop are checked.")
  expect(screen.queryByText(/is not checked/)).toBeNull()
  fireEvent.change(screen.getByRole("combobox", { name: "Node" }), {
    target: { value: "n1" },
  })
  expect(onNodeChange).toHaveBeenCalledWith("n1")
  cleanup()

  show(map, "n1")
  const row = screen.getByRole("button", { name: "Pod web in shop" })
  within(row.closest("li") as HTMLElement).getByText("Loses 1 of 1 ready Pod")
  screen.getByText(
    "Whether these Pods can start on another Node is not checked.",
  )
  cleanup()

  show({ ...map, truncated: ["Pod"] }, "n1")
  screen.getByText(
    "The impact can't be determined: not all Pods could be read.",
  )
  expect(screen.queryByRole("button", { name: "Pod web in shop" })).toBeNull()
  cleanup()

  // A Node whose Pods disappeared after selection also stays in the selector.
  show(map, "gone")
  screen.getByText("No workload has a ready Pod on gone")
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Node" }).value,
  ).toBe("gone")
})

it("adds the host, marked as a host, to a Service that loses its routing destination", () => {
  const map = data({
    pods: [mapPod("shop", "web", { node: "n1", labels: { app: "web" } })],
    services: [
      {
        kind: "Service",
        metadata: { name: "web", namespace: "shop", uid: "svc" },
        spec: { selector: { app: "web" } },
      },
    ],
    ingresses: [
      {
        kind: "Ingress",
        metadata: { name: "web", namespace: "shop", uid: "ing" },
        spec: {
          rules: [
            {
              host: "a.example",
              http: { paths: [{ backend: { service: { name: "web" } } }] },
            },
          ],
        },
      },
    ],
  })
  render(
    <NodeImpactResult
      data={map}
      model={buildClusterMap(map)}
      node="n1"
      nodeCount={null}
      onNodeChange={() => {}}
      onShow={() => {}}
    />,
  )
  screen.getByText("Service web has no other ready Pod (hosts: a.example)")
})
