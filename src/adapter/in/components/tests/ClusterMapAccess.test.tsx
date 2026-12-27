import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapPod } from "@/domain/cluster-map"
import { mapPod } from "@/domain/tests/cluster-map-data"

// Count how many times reachability was computed.
const { accessMap } = vi.hoisted(() => ({ accessMap: vi.fn() }))
vi.mock("@/domain/cluster-map", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/domain/cluster-map")>()
  accessMap.mockImplementation(actual.accessMap)
  return { ...actual, accessMap }
})

const pod = (name: string, app: string, extra: Partial<MapPod> = {}) =>
  mapPod("shop", name, { labels: { app }, node: null, ...extra })

const dataOf = (pods: MapPod[]): ClusterMapData => ({
  namespaces: [],
  pods,
  workloads: [],
  services: [],
  ingresses: [],
  networkPolicies: [],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
})

it("does not recompute reachability when a re-read during selection changes only the Pod status text", () => {
  const element = (data: ClusterMapData) => (
    <ClusterMap
      data={data}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />
  )
  const { rerender } = render(
    element(dataOf([pod("web", "web"), pod("db", "db")])),
  )
  fireEvent.click(screen.getAllByTitle(/^Pod web:/)[0])
  const calls = accessMap.mock.calls.length
  expect(calls).toBeGreaterThan(0)

  // The Restarts count and Ready change on every re-read.
  rerender(
    element(
      dataOf([
        pod("web", "web"),
        pod("db", "db", { restarts: "1", ready: "0/1" }),
      ]),
    ),
  )
  expect(accessMap.mock.calls.length).toBe(calls)

  // If labels change, recompute.
  rerender(element(dataOf([pod("web", "web"), pod("db", "cache")])))
  expect(accessMap.mock.calls.length).toBeGreaterThan(calls)
})

it("the map drawing area is a region that can be entered by keyboard", () => {
  // If the previous test's render remains, multiple regions are found.
  cleanup()
  render(
    <ClusterMap
      data={dataOf([pod("web", "web")])}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )
  expect(
    screen.getByRole("region", { name: "Map canvas" }).getAttribute("tabindex"),
  ).toBe("0")
})

it.each([
  ["without pressing", "returns focus to the map itself", false],
  ["after a mouse press", "does not move focus", true],
])(
  "after using the panel by keyboard, %s on a spot that takes no focus, %s when the selected item disappears",
  (_, __, pressed) => {
    cleanup()
    // jsdom has no :focus-visible, so answer that the focused element was reached by keyboard.
    const matches = Element.prototype.matches
    const spy = vi
      .spyOn(Element.prototype, "matches")
      .mockImplementation(function (this: Element, selector: string) {
        return selector === ":focus-visible"
          ? document.activeElement === this
          : matches.call(this, selector)
      })
    try {
      const element = (data: ClusterMapData) => (
        <ClusterMap
          data={data}
          loading={false}
          progress={null}
          reading={false}
          error=""
          onRefresh={() => {}}
          onOpen={() => {}}
          onShowNamespace={() => {}}
        />
      )
      const { rerender } = render(
        element(dataOf([pod("web", "web"), pod("db", "db")])),
      )
      fireEvent.click(screen.getAllByTitle(/^Pod web:/)[0])
      const panel = screen.getByRole("complementary", { name: "Selection" })
      within(panel).getByRole("button", { name: "Clear selection" }).focus()
      if (pressed) {
        // Press the panel heading text with the mouse. Focus leaves with no destination.
        const heading = within(panel).getAllByRole("heading")[0]
        fireEvent.pointerDown(heading)
        ;(document.activeElement as HTMLElement).blur()
      }

      // The selected web disappears on a re-read.
      rerender(element(dataOf([pod("db", "db")])))
      expect(
        screen.queryByRole("complementary", { name: "Selection" }),
      ).toBeNull()
      const canvas = screen.getByRole("region", { name: "Map canvas" })
      if (pressed) {
        expect(document.activeElement).toBe(document.body)
      } else {
        expect(document.activeElement).toBe(canvas)
      }
    } finally {
      spy.mockRestore()
    }
  },
)
