import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, MAP, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterMapData } from "@/domain/cluster-map"
import { LIST_LIMIT } from "@/domain/resource"
import { mapPod } from "@/domain/tests/cluster-map-data"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
  // Do not carry the :focus-visible replacement over either.
  vi.restoreAllMocks()
})

// :focus-visible in jsdom (31) always returns true when there is focus, whether after focus(), a
// key press or a mouse press (verified in the container). Tests that distinguish keyboard and mouse
// decide only the :focus-visible answer and leave other selectors (testing-library uses them too)
// as is. The panel remembers the answer at the time focus lands, so call this before moving focus.
function stubFocusVisible(keyboard: boolean) {
  const matches = Element.prototype.matches
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    return selector === ":focus-visible"
      ? keyboard && document.activeElement === this
      : matches.call(this, selector)
  })
}

it("choosing Cluster Map shows the map in place of the search box and list", async () => {
  const { api } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))

  // Namespaces become cards, and the failing workload is visible.
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  expect(screen.getByRole("group", { name: "Namespace ops" })).toBeTruthy()
  expect(shop.getAttribute("data-health")).toBe("failing")
  expect(within(shop).getByText("1 failing")).toBeTruthy()
  const web = within(shop).getByTitle("Deployment web: 1/2 ready (failing)")
  // Failing Pods are listed first.
  expect(
    within(shop)
      .getAllByRole("button", { name: /^Pod web-/ })
      .map((dot) => dot.getAttribute("aria-label")),
  ).toEqual([
    "Pod web-b: CrashLoopBackOff, 0/1 ready, 4 restarts",
    "Pod web-a: Running, 1/1 ready, 0 restarts",
  ])
  expect(within(shop).getByTitle("Service web (ClusterIP)")).toBeTruthy()
  // The search box filters the list, so it is not shown during the map.
  expect(
    screen.queryByRole("combobox", { name: "Search resources" }),
  ).toBeNull()
  expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()

  // The selection can be opened in the detail pane.
  fireEvent.click(web)
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(panel).getByText("Deployment in shop")).toBeTruthy()
  fireEvent.click(within(panel).getByRole("button", { name: "Open details" }))
  const pane = await screen.findByRole("dialog")
  expect(within(pane).getByText("Deployment in shop")).toBeTruthy()
  fireEvent.click(within(pane).getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  // Choosing a kind on the left returns to the list.
  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  await screen.findByRole("cell", { name: "services-1" })
  expect(
    screen.getByRole("combobox", { name: "Search resources" }),
  ).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Cluster Map" })).toBeNull()
})

it("while the map is shown, Reconnect and the read-only toggle are also on the connection row", async () => {
  const { api } = fakeApi()
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByRole("group", { name: "Namespace shop" })

  const row = screen.getByRole("group", { name: "Connection" })
  expect(within(row).getByRole("button", { name: "Reconnect" })).toBeTruthy()
  expect(within(row).getByRole("button", { name: "Writable" })).toBeTruthy()
})

it("reselecting with right panel buttons or clearing the selection by keyboard does not lose focus", async () => {
  stubFocusVisible(true)
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  const web = within(shop).getByTitle("Deployment web: 1/2 ready (failing)")
  const panel = () => screen.getByRole("complementary", { name: "Selection" })
  // fireEvent.click does not move focus, so move it first, as when arriving by keyboard and
  // pressing.
  const press = (button: HTMLElement) => {
    button.focus()
    fireEvent.click(button)
  }

  // When chosen from a map row, keep it on the row (do not steal it into the panel).
  press(web)
  expect(document.activeElement).toBe(web)

  // Choosing again inside the panel recreates the pressed button with the panel, so move to the new
  // panel's heading.
  press(within(panel()).getByRole("button", { name: /web-b/ }))
  expect(document.activeElement).toBe(
    within(panel()).getByRole("heading", { name: "web-b" }),
  )
  // Pressing the selected Pod again does not recreate the panel, so it stays on the pressed button.
  const pod = within(panel()).getByRole("button", { name: /web-b/ })
  press(pod)
  expect(document.activeElement).toBe(pod)
  press(within(panel()).getByRole("button", { name: "Select Deployment web" }))
  expect(document.activeElement).toBe(
    within(panel()).getByRole("heading", { name: "web" }),
  )

  // Clearing the selection by keyboard returns to the selected map row.
  press(within(panel()).getByRole("button", { name: "Clear selection" }))
  expect(screen.queryByRole("complementary", { name: "Selection" })).toBeNull()
  expect(document.activeElement).toBe(web)

  // If the selected row is hidden by the filter, return to the map itself.
  press(web)
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "ops" },
  })
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: "Namespace shop" })).toBeNull(),
  )
  press(within(panel()).getByRole("button", { name: "Clear selection" }))
  expect(document.activeElement).toBe(
    document.querySelector('[data-slot="zoom-pane"]'),
  )
})

it("clearing the selection with the mouse focuses neither the map row nor the map (no scroll)", async () => {
  stubFocusVisible(false)
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  const web = within(shop).getByTitle("Deployment web: 1/2 ready (failing)")
  web.focus()
  fireEvent.click(web)
  // Chromium (WebView2) also puts focus on buttons pressed with the mouse, so check the case where
  // it lands.
  const close = within(
    screen.getByRole("complementary", { name: "Selection" }),
  ).getByRole("button", { name: "Clear selection" })
  close.focus()
  fireEvent.click(close)
  expect(screen.queryByRole("complementary", { name: "Selection" })).toBeNull()
  expect(document.activeElement).not.toBe(close)
  expect(document.activeElement).not.toBe(web)
  expect(document.activeElement).not.toBe(
    document.querySelector('[data-slot="zoom-pane"]'),
  )
})

it.each([
  ["keyboard", "returns focus to the map itself", true],
  ["mouse", "does not move focus", false],
])(
  "when the selected Pod disappears on re-read, after %s use it %s",
  async (_, __, keyboard) => {
    stubFocusVisible(keyboard)
    const { api } = fakeApi()
    let data = MAP
    api.clusterMap = async () => data
    await openCluster(api)
    fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
    const shop = await screen.findByRole("group", { name: "Namespace shop" })
    fireEvent.click(within(shop).getByRole("button", { name: /^Pod web-b:/ }))
    const panel = screen.getByRole("complementary", { name: "Selection" })
    within(panel).getByRole("button", { name: "Clear selection" }).focus()

    // Re-read the map where web-b was recreated and disappeared. Clicking Refresh does not move
    // focus.
    data = {
      ...MAP,
      pods: MAP.pods.filter((pod) => pod.name !== "web-b"),
    }
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("complementary", { name: "Selection" }),
      ).toBeNull(),
    )
    const canvas = document.querySelector('[data-slot="zoom-pane"]')
    if (keyboard) {
      expect(document.activeElement).toBe(canvas)
    } else {
      expect(document.activeElement).toBe(document.body)
    }
  },
)

it("the map zooms with Ctrl/⌘ + wheel and keys, and card arrangement does not change with zoom", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const map = await screen.findByRole("region", { name: "Cluster Map" })
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  const place = () => [shop.style.left, shop.style.top]
  const before = place()
  const zoom = () => within(map).getByText(/^\d+%$/).textContent
  const fit = within(map).getByRole("button", { name: "Fit to screen" })
  const pane = map.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
  if (!pane) throw new Error("zoom pane is missing")
  // It is a small map, so the whole fits at 100%.
  expect(zoom()).toBe("100%")
  expect(fit.getAttribute("aria-pressed")).toBe("true")

  // A wheel without modifier keys does not change the zoom (it scrolls).
  fireEvent.wheel(pane, { deltaY: -120 })
  expect(zoom()).toBe("100%")
  fireEvent.wheel(pane, { deltaY: -120, ctrlKey: true })
  expect(zoom()).toBe("111%")
  expect(fit.getAttribute("aria-pressed")).toBe("false")
  fireEvent.wheel(pane, { deltaY: 120, metaKey: true })
  expect(zoom()).toBe("100%")

  fireEvent.keyDown(document.body, { key: "-", ctrlKey: true })
  expect(zoom()).toBe("90%")
  fireEvent.keyDown(document.body, { key: "+", metaKey: true, shiftKey: true })
  fireEvent.keyDown(document.body, { key: "=", metaKey: true })
  expect(zoom()).toBe("110%")
  fireEvent.keyDown(document.body, { key: "0", ctrlKey: true })
  expect(zoom()).toBe("100%")
  expect(fit.getAttribute("aria-pressed")).toBe("false")
  fireEvent.keyDown(document.body, { key: "!", code: "Digit1", shiftKey: true })
  expect(fit.getAttribute("aria-pressed")).toBe("true")
  // Card positions (coordinates before zoom) do not change on zooming in and out.
  expect(place()).toEqual(before)

  // Typing Shift + 1 in the name filter field just enters text.
  fireEvent.keyDown(document.body, { key: "-", ctrlKey: true })
  const filter = within(map).getByRole("textbox", { name: "Filter map" })
  fireEvent.keyDown(filter, { key: "!", code: "Digit1", shiftKey: true })
  expect(fit.getAttribute("aria-pressed")).toBe("false")

  // While the detail pane is open, keys do not zoom the map.
  fireEvent.click(
    within(shop).getByTitle("Deployment web: 1/2 ready (failing)"),
  )
  fireEvent.click(screen.getByRole("button", { name: "Open details" }))
  const dialog = await screen.findByRole("dialog")
  const zoomed = zoom()
  for (const stroke of [
    { key: "-", ctrlKey: true },
    { key: "=", ctrlKey: true },
    { key: "0", ctrlKey: true },
    { key: "!", code: "Digit1", shiftKey: true },
  ])
    fireEvent.keyDown(dialog, stroke)
  expect(zoom()).toBe(zoomed)
  expect(fit.getAttribute("aria-pressed")).toBe("false")
})

it("the map is grabbed and moved by wheel click or the left button while holding Space", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const map = await screen.findByRole("region", { name: "Cluster Map" })
  await screen.findByRole("group", { name: "Namespace shop" })
  const pane = map.querySelector<HTMLElement>('[data-slot="zoom-pane"]')
  if (!pane) throw new Error("zoom pane is missing")
  const pan = () => pane.getAttribute("data-pan")

  // Grab with a wheel click (middle button) and stop on release.
  fireEvent.pointerDown(pane, { button: 1 })
  expect(pan()).toBe("dragging")
  fireEvent.pointerUp(pane, { button: 1 })
  expect(pan()).toBeNull()
  // The left button alone does not grab (rows can be pressed).
  fireEvent.pointerDown(pane, { button: 0 })
  expect(pan()).toBeNull()
  fireEvent.pointerUp(pane, { button: 0 })

  // Space signals grabbing only while the pointer is over the map.
  fireEvent.keyDown(document.body, { key: " ", code: "Space" })
  expect(pan()).toBeNull()
  fireEvent.keyUp(document.body, { key: " ", code: "Space" })
  fireEvent.pointerMove(pane)
  // In the name filter field it is just a space.
  const filter = within(map).getByRole("textbox", { name: "Filter map" })
  fireEvent.keyDown(filter, { key: " ", code: "Space" })
  expect(pan()).toBeNull()
  fireEvent.keyUp(filter, { key: " ", code: "Space" })

  fireEvent.keyDown(document.body, { key: " ", code: "Space" })
  expect(pan()).toBe("ready")
  fireEvent.pointerDown(pane, { button: 0 })
  expect(pan()).toBe("dragging")
  fireEvent.pointerUp(pane, { button: 0 })
  expect(pan()).toBe("ready")
  fireEvent.keyUp(document.body, { key: " ", code: "Space" })
  expect(pan()).toBeNull()
})

it("in a hidden tab, / does not enter the search box, keys do not zoom the map and Space does not grab", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  // Leave the first on the list and show the map on the second.
  const hiddenBox = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await screen.findByRole("cell", { name: "pods-1" })
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const hiddenMap = await screen.findByRole("region", { name: "Cluster Map" })
  await screen.findByRole("group", { name: "Namespace shop" })
  const zoom = (map: HTMLElement) => within(map).getByText(/^\d+%$/).textContent

  // Does not stop the default behavior (the hidden search box did not take it).
  expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(true)
  expect(document.activeElement).not.toBe(hiddenBox)

  // Leaving the pointer over the second map, return to the first and show the map there too.
  const hiddenPane = hiddenMap.querySelector<HTMLElement>(
    '[data-slot="zoom-pane"]',
  )
  if (!hiddenPane) throw new Error("zoom pane is missing")
  fireEvent.pointerMove(hiddenPane)
  // There are two tabs of the same context, so the headings get a distinguishing mark.
  fireEvent.click(screen.getAllByRole("tab", { name: /^dev/ })[0])
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shownMap = await screen.findByRole("region", { name: "Cluster Map" })
  await within(shownMap).findByRole("group", { name: "Namespace shop" })

  // Ctrl + ; on JIS layouts zooms in too. The hidden map's zoom does not change.
  fireEvent.keyDown(document.body, { key: ";", ctrlKey: true })
  expect(zoom(shownMap)).toBe("110%")
  expect(zoom(hiddenMap)).toBe("100%")
  fireEvent.keyDown(document.body, { key: " ", code: "Space" })
  expect(hiddenPane.getAttribute("data-pan")).toBeNull()
  fireEvent.keyUp(document.body, { key: " ", code: "Space" })
})

it("choosing a subject on the map shows reachability derived from NetworkPolicy", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  const ops = screen.getByRole("group", { name: "Namespace ops" })
  expect(
    screen.getByText(
      /Reachability is derived from 1 NetworkPolicy manifest\. /,
    ),
  ).toBeTruthy()
  // Before selecting, workloads selected by a policy are marked.
  expect(within(shop).getAllByText("Restricted by NetworkPolicy")).toHaveLength(
    1,
  )

  // From web to db, the policy allows only TCP 5432.
  fireEvent.click(
    within(shop).getByTitle("Deployment web: 1/2 ready (failing)"),
  )
  expect(
    within(shop).getByTitle("To this: allowed on TCP 5432 (shop/db-ingress)"),
  ).toBeTruthy()
  // The reverse direction and between web Pods are not restricted.
  expect(within(shop).getAllByTitle("From this: not restricted")).toHaveLength(
    2,
  )
  expect(within(ops).getByTitle("To this: not restricted")).toBeTruthy()
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(panel).getByText("Allowed by policy (1)")).toBeTruthy()
  const db = within(panel).getByRole("button", { name: /^shop\/db, TCP 5432/ })
  // Pressing a listed peer changes the panel subject to that peer.
  fireEvent.click(db)
  expect(
    within(screen.getByRole("complementary", { name: "Selection" })).getByRole(
      "heading",
      { level: 3, name: "db" },
    ),
  ).toBeTruthy()

  // Selecting a Pod dot also counts the result with another Pod of the same workload (web-b). The
  // other one is tool in ops.
  fireEvent.click(
    within(shop).getByTitle("Pod web-a: Running, 1/1 ready, 0 restarts"),
  )
  const podPanel = screen.getByRole("complementary", { name: "Selection" })
  expect(within(podPanel).getByText("Pod in shop")).toBeTruthy()
  // Count within the heading for each direction.
  const direction = (title: string) => {
    const section = within(podPanel).getByText(title).closest("section")
    if (!section) throw new Error(`${title} section is missing`)
    return within(section)
  }
  expect(
    direction("Outbound: what this can reach").getByText(
      "Not restricted on either side: 2 workloads",
    ),
  ).toBeTruthy()
  expect(
    direction("Inbound: what can reach this").getByText(
      "Not restricted on either side: 3 workloads",
    ),
  ).toBeTruthy()

  // The ops Pod cannot reach db.
  fireEvent.click(within(ops).getByTitle("Pod tool: Running 1/1 (ok)"))
  expect(
    within(shop).getByTitle(
      "To this: blocked: no ingress rule allows it (shop/db-ingress)",
    ),
  ).toBeTruthy()
  // Blocked peers are folded and listed when opened.
  const toolPanel = within(
    screen.getByRole("complementary", { name: "Selection" }),
  )
  expect(toolPanel.getByText("Blocked (1)")).toBeTruthy()
  expect(toolPanel.queryByRole("button", { name: /^shop\/db/ })).toBeNull()
  fireEvent.click(
    toolPanel.getByRole("button", { name: "Show blocked (outbound)" }),
  )
  expect(toolPanel.getByRole("button", { name: /^shop\/db/ })).toBeTruthy()
  expect(
    screen.getByText(/^Not restricted on either side: 1 workload$/),
  ).toBeTruthy()

  // Filtering by name hides namespaces that do not match.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "ops" },
  })
  expect(screen.queryByRole("group", { name: "Namespace shop" })).toBeNull()
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Problems only" }))
  expect(screen.queryByRole("group", { name: "Namespace ops" })).toBeNull()
  expect(screen.getByTitle("Deployment web: 1/2 ready (failing)")).toBeTruthy()
  expect(screen.queryAllByTitle(/^Pod db:/)).toHaveLength(0)
})

it("when rows hidden by the filter are not reached, arrows are not merged into one whole-namespace arrow", async () => {
  const { api } = fakeApi()
  // ops tool reaches web-a and web-b in shop but not db-c.
  api.clusterMap = async () => ({
    ...MAP,
    pods: [
      ...["web-a", "web-b", "db-c"].map((name) =>
        mapPod("shop", name, { labels: { app: name } }),
      ),
      mapPod("ops", "web-tool"),
    ],
    workloads: [],
    services: [],
    networkPolicies: [
      {
        kind: "NetworkPolicy",
        metadata: { name: "from-anywhere", namespace: "shop", uid: "np-1" },
        spec: {
          podSelector: {
            matchExpressions: [
              { key: "app", operator: "In", values: ["web-a", "web-b"] },
            ],
          },
          policyTypes: ["Ingress"],
          ingress: [{ from: [{ namespaceSelector: {} }] }],
        },
      },
      {
        kind: "NetworkPolicy",
        metadata: { name: "deny", namespace: "shop", uid: "np-2" },
        spec: {
          podSelector: { matchLabels: { app: "db-c" } },
          policyTypes: ["Ingress"],
        },
      },
    ],
  })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const ops = await screen.findByRole("group", { name: "Namespace ops" })
  fireEvent.click(within(ops).getByTitle("Pod web-tool: Running 1/1 (ok)"))
  // One arrow to each of the two reachable rows.
  const arrows = () => document.querySelectorAll("svg path[marker-end]")
  expect(arrows()).toHaveLength(2)
  // Dots flow along each arrow, on the same line in the same direction.
  for (const arrow of arrows()) {
    const flow = arrow.nextElementSibling
    expect(flow?.getAttribute("d")).toBe(arrow.getAttribute("d"))
    expect(flow?.getAttribute("class")).toContain("animate-flow")
  }

  // Before filtering, there is the db-c row.
  expect(screen.getByTitle("Pod db-c: Running 1/1 (ok)")).toBeTruthy()
  // Even with db-c hidden, do not look only at the remaining two rows and make one "reaches
  // everything in the namespace" arrow.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web" },
  })
  expect(screen.queryByTitle("Pod db-c: Running 1/1 (ok)")).toBeNull()
  expect(arrows()).toHaveLength(2)

  // Hiding the two reachable rows too gives zero arrows. The selected Pod's row remains and drawing
  // does not break.
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web-tool" },
  })
  expect(screen.queryByTitle("Pod web-a: Running 1/1 (ok)")).toBeNull()
  expect(screen.queryByTitle("Pod web-b: Running 1/1 (ok)")).toBeNull()
  expect(screen.getByTitle("Pod web-tool: Running 1/1 (ok)")).toBeTruthy()
  expect(arrows()).toHaveLength(0)
})

it("a map with two or more NetworkPolicies words the reachability note in the plural", async () => {
  const { api } = fakeApi()
  const policy = (name: string, uid: string) => ({
    kind: "NetworkPolicy",
    metadata: { name, namespace: "shop", uid },
    spec: { podSelector: {}, policyTypes: ["Ingress"] },
  })
  api.clusterMap = async () => ({
    ...MAP,
    networkPolicies: [policy("deny-a", "np-1"), policy("deny-b", "np-2")],
  })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByRole("group", { name: "Namespace shop" })
  expect(
    screen.getByText(
      /Reachability is derived from 2 NetworkPolicy manifests\. /,
    ),
  ).toBeTruthy()
})

it("a map that could not read NetworkPolicy shows the reason instead of reachability", async () => {
  const { api } = fakeApi()
  api.clusterMap = async () => ({
    ...MAP,
    networkPolicies: [],
    failed: [{ kind: "NetworkPolicy", reason: "forbidden", partial: false }],
    truncated: ["Pod"],
    otherPolicyApis: ["cilium.io"],
  })
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })

  expect(
    screen.getByText("Could not read: NetworkPolicy (forbidden)"),
  ).toBeTruthy()
  expect(
    screen.getByText(
      `Not all could be read (at most ${LIST_LIMIT.toLocaleString("en-US")} of each kind), only part is on the map: Pod`,
    ),
  ).toBeTruthy()
  // Do not show "not restricted" when it could not be read.
  expect(
    screen.getByText(
      /Reachability is not shown because not all of these could be read: NetworkPolicy\..*not evaluated: cilium\.io/,
    ),
  ).toBeTruthy()
  fireEvent.click(within(shop).getByTitle("Pod db: Running 1/1 (ok)"))
  expect(within(shop).queryByTitle(/^To this:/)).toBeNull()
  expect(
    within(screen.getByRole("complementary", { name: "Selection" })).getByText(
      /Not shown, because not all of these could be read: NetworkPolicy/,
    ),
  ).toBeTruthy()
})

it("if the map cannot be read, shows the reason and can re-read", async () => {
  const { api } = fakeApi()
  let fail = true
  api.clusterMap = async () => {
    if (fail) throw "connection refused"
    return MAP
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))

  // When there is no map yet, only the reason is shown as a sentence, so capitalize the first
  // letter.
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Connection refused",
  )
  fail = false
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByRole("group", { name: "Namespace shop" })
  expect(screen.queryByRole("alert")).toBeNull()
})

it("switching to the list and back while the map loads does not restart it and shows its result", async () => {
  const { api } = fakeApi()
  const finishes: ((data: ClusterMapData) => void)[] = []
  api.clusterMap = () =>
    new Promise<ClusterMapData>((resolve) => finishes.push(resolve))
  await openCluster(api)

  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await waitFor(() => expect(finishes).toHaveLength(1))

  // The map remains hidden after switching to the list and the hook keeps the loading, so returning
  // does not read again.
  for (let round = 0; round < 3; round++) {
    fireEvent.click(screen.getByRole("button", { name: "Pods" }))
    await screen.findByRole("cell", { name: "pods-1" })
    fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  }
  await act(async () => {})
  expect(finishes).toHaveLength(1)

  // Even if reading finishes while on the list, show the result without discarding it.
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await act(async () => finishes[0](MAP))
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  expect(
    await screen.findByRole("group", { name: "Namespace shop" }),
  ).toBeTruthy()
})

it("a tab that showed the map keeps filter and selection, reads nothing on the list and re-reads on return", async () => {
  const { api } = fakeApi()
  let reads = 0
  api.clusterMap = async () => {
    reads += 1
    return MAP
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const shop = await screen.findByRole("group", { name: "Namespace shop" })
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web" },
  })
  fireEvent.click(
    within(shop).getByTitle("Deployment web: 1/2 ready (failing)"),
  )
  expect(reads).toBe(1)

  // Move to the list with a left kind. The map is hidden and not read while on the list.
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await screen.findByRole("cell", { name: "pods-1" })
  expect(screen.queryByRole("region", { name: "Cluster Map" })).toBeNull()
  await act(async () => {})
  expect(reads).toBe(1)

  // On return, show the previous filter and selection as is and re-read once immediately.
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await waitFor(() => expect(reads).toBe(2))
  expect(
    (screen.getByRole("textbox", { name: "Filter map" }) as HTMLInputElement)
      .value,
  ).toBe("web")
  expect(
    within(screen.getByRole("complementary", { name: "Selection" })).getByText(
      "Deployment in shop",
    ),
  ).toBeTruthy()

  // The selection remains even after moving to the list with the namespace's Show resources and
  // returning.
  fireEvent.click(
    within(screen.getByRole("group", { name: "Namespace shop" })).getByTitle(
      "Namespace shop",
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Show resources" }))
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Cluster Map" })).toBeNull(),
  )
  await act(async () => {})
  expect(reads).toBe(2)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await waitFor(() => expect(reads).toBe(3))
  expect(
    within(screen.getByRole("group", { name: "Namespace shop" }))
      .getByTitle("Namespace shop")
      .getAttribute("aria-pressed"),
  ).toBe("true")
})

it("moving to the list via the map's Show resources also announces the all-kinds result count", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await screen.findByRole("group", { name: "Namespace shop" })

  fireEvent.click(
    within(screen.getByRole("group", { name: "Namespace shop" })).getByTitle(
      "Namespace shop",
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "Show resources" }))
  const box = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("namespace=shop")
  await screen.findByRole("region", { name: "Search results" })
  await waitFor(() =>
    expect(
      box.closest("search")?.querySelector('[role="status"]')?.textContent,
    ).toMatch(/^\d+ match(es)?$/),
  )
})
