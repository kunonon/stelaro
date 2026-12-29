import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapObject } from "@/domain/cluster-map"
import { NETWORK_POLICY_KIND, RESOURCE_KINDS } from "@/domain/resource"
import { serviceReach } from "@/domain/service-reach"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

// Count the number of computations. The content is the real one.
vi.mock("@/domain/service-reach", async (original) => {
  const actual = await original<typeof import("@/domain/service-reach")>()
  return { ...actual, serviceReach: vi.fn(actual.serviceReach) }
})

afterEach(cleanup)

const object = (
  kind: string,
  namespace: string,
  name: string,
  spec?: unknown,
): MapObject => ({
  kind,
  metadata: { name, namespace, uid: `${kind}/${namespace}/${name}` },
  spec,
})

// web accepts only port 80 from peers whose namespace has the label team=web.
const webIngress = object("NetworkPolicy", "shop", "web-ingress", {
  podSelector: { matchLabels: { app: "web" } },
  policyTypes: ["Ingress"],
  ingress: [
    { from: [{ podSelector: {} }], ports: [{ port: 80 }] },
    { from: [{ namespaceSelector: { matchLabels: { team: "web" } } }] },
  ],
})
const service = (targetPort: number) =>
  object("Service", "shop", "web", {
    selector: { app: "web" },
    ports: [{ port: 80, targetPort }],
  })

const mapData = (parts: Partial<ClusterMapData> = {}) =>
  data({
    namespaces: ["ops", "shop"].map((name) => ({
      kind: "Namespace",
      metadata: { name, uid: name },
    })),
    pods: [
      mapPod("shop", "web", { labels: { app: "web" } }),
      mapPod("shop", "api", { labels: { app: "api" } }),
      mapPod("ops", "tool", { labels: { app: "tool" } }),
    ],
    services: [service(8080)],
    networkPolicies: [webIngress],
    ...parts,
  })

function show(first = mapData()) {
  const onOpen = vi.fn()
  const onDraft = vi.fn()
  const map = (next: ClusterMapData) => (
    <ClusterMap
      data={next}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={onOpen}
      onDraft={onDraft}
      onShowNamespace={() => {}}
    />
  )
  const { rerender } = render(map(first))
  return {
    onOpen,
    onDraft,
    reload: (next: ClusterMapData) => rerender(map(next)),
  }
}

const select = (title: RegExp | string) => {
  fireEvent.click(screen.getAllByTitle(title)[0])
  return screen.getByRole("complementary", { name: "Selection" })
}
const button = (name: string | RegExp, within_: HTMLElement = document.body) =>
  within(within_).getByRole("button", { name })

const openWhy = () => {
  const panel = select(/^Pod web: .*\(ok\)$/)
  fireEvent.click(button("Show blocked (inbound)", panel))
  fireEvent.click(button("Why: ops/tool (inbound)", panel))
  return panel
}

it("opens the unmatched conditions with Why, and can open the details of the policy and Namespace", () => {
  const { onOpen } = show()
  const panel = openWhy()
  expect(within(panel).getByText("Example: tool to web")).toBeTruthy()
  expect(within(panel).getByText("namespaceSelector: team=web")).toBeTruthy()
  expect(panel.textContent).toContain("namespace ops has no label team")
  expect(
    button("Hide: ops/tool (inbound)", panel).getAttribute("aria-expanded"),
  ).toBe("true")

  fireEvent.click(button("Open Namespace ops", panel))
  expect(onOpen).toHaveBeenLastCalledWith({
    kind: RESOURCE_KINDS.find(({ kind }) => kind === "Namespace"),
    namespace: null,
    name: "ops",
  })
  // Can be opened from either name, Restricted by or Why.
  const links = within(panel).getAllByRole("button", {
    name: "Open NetworkPolicy shop/web-ingress",
  })
  expect(links).toHaveLength(2)
  for (const link of links) {
    fireEvent.click(link)
    expect(onOpen).toHaveBeenLastCalledWith({
      kind: NETWORK_POLICY_KIND,
      namespace: "shop",
      name: "web-ingress",
    })
  }
})

it("updates the open explanation on re-read, and moves focus to the heading if the block clears and the row disappears", () => {
  const { reload } = show()
  const panel = openWhy()
  const labelled = (team: string) =>
    mapData({
      namespaces: [
        {
          kind: "Namespace",
          metadata: { name: "ops", uid: "ops", labels: { team } },
        },
        { kind: "Namespace", metadata: { name: "shop", uid: "shop" } },
      ],
    })
  reload(labelled("ops"))
  expect(panel.textContent).toContain("namespace ops has team=ops")

  button("Hide: ops/tool (inbound)", panel).focus()
  reload(labelled("web"))
  expect(
    within(panel).queryByRole("button", { name: /^(Why|Hide): ops\/tool/ }),
  ).toBeNull()
  expect(document.activeElement).toBe(
    within(panel).getByRole("heading", { level: 3 }),
  )
})

it("warns about a policy that allows only the Service's number, and the warning disappears on a map with just targetPort fixed", () => {
  const { reload } = show()
  const panel = select(/^Pod web: .*\(ok\)$/)
  const warning =
    "web:80: The policy allows the Service port 80, not the pod port 8080 (shop/web-ingress)"
  // Once at the head of Inbound, and in the title of the peer row.
  expect(within(panel).getAllByText(warning)).toHaveLength(1)
  const line = within(panel).getByText("web:80 → 8080: blocked")
  expect(line.closest("li")?.title).toBe(warning)
  // Screen readers can also tell which line the warning is for.
  expect(line.textContent).toBe(`web:80 → 8080: blocked, warning: ${warning}`)

  reload(mapData({ services: [service(80)] }))
  expect(within(panel).queryByText(warning)).toBeNull()
  expect(within(panel).getByText("web:80 → 80: allowed")).toBeTruthy()
})

it("shows DNS results when a workload or Pod is selected, not a namespace", () => {
  show(
    mapData({
      pods: [
        ...mapData().pods,
        mapPod("kube-system", "coredns", {
          labels: { "k8s-app": "kube-dns" },
          dnsPolicy: "Default",
        }),
      ],
      services: [
        object("Service", "kube-system", "kube-dns", {
          selector: { "k8s-app": "kube-dns" },
          ports: [{ port: 53, protocol: "UDP" }],
        }),
      ],
      networkPolicies: [
        object("NetworkPolicy", "shop", "no-egress", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Egress"],
        }),
      ],
    }),
  )
  const api = select(/^Pod api: .*\(ok\)$/)
  expect(
    within(api).getByRole("heading", {
      name: "Cluster DNS: blocked (UDP)",
    }),
  ).toBeTruthy()
  expect(within(api).getByText("kube-system/kube-dns")).toBeTruthy()
  expect(
    within(api).getByText(
      "UDP 53: blocked, no egress rule allows it (shop/no-egress)",
    ),
  ).toBeTruthy()
  expect(within(api).getByText(/^Checks only traffic/)).toBeTruthy()
  const web = select(/^Pod web: .*\(ok\)$/)
  expect(within(web).getByText("UDP 53: not restricted")).toBeTruthy()
  expect(within(web).queryByText(/^Checks only traffic/)).toBeNull()
  const shop = select("Namespace shop")
  expect(within(shop).queryByRole("heading", { name: /DNS/ })).toBeNull()
})

it("shows the range, current replicas, and warning reason when an HPA target workload is selected, and opens details from the name", () => {
  const { onOpen } = show(
    mapData({
      workloads: [
        { ...object("Deployment", "shop", "front", { replicas: 3 }) },
        { ...object("Deployment", "shop", "plain", { replicas: 0 }) },
      ],
      autoscalers: [
        {
          ...object("HorizontalPodAutoscaler", "shop", "front-hpa", {
            scaleTargetRef: {
              apiVersion: "apps/v1",
              kind: "Deployment",
              name: "front",
            },
            minReplicas: 1,
            maxReplicas: 3,
          }),
          status: {
            currentReplicas: 3,
            conditions: [
              {
                type: "ScalingLimited",
                status: "True",
                reason: "TooManyReplicas",
              },
            ],
          },
        },
      ],
    }),
  )
  const panel = select(/^Deployment front: /)
  const section = within(panel).getByRole("heading", {
    name: "Autoscaler: at max",
  }).parentElement as HTMLElement
  expect(within(section).getByText("1 to 3 replicas, 3 now")).toBeTruthy()
  expect(within(section).getByText(/^At maxReplicas/)).toBeTruthy()
  fireEvent.click(
    within(section).getByRole("button", {
      name: "Open HorizontalPodAutoscaler shop/front-hpa",
    }),
  )
  expect(onOpen).toHaveBeenCalledWith({
    kind: expect.objectContaining({
      group: "autoscaling",
      version: "v2",
      plural: "horizontalpodautoscalers",
    }),
    namespace: "shop",
    name: "front-hpa",
  })
  const plain = select(/^Deployment plain: /)
  expect(
    within(plain).queryByRole("heading", { name: /^Autoscaler/ }),
  ).toBeNull()
})

it("adds DNS blocked to the row, with the reason for screen readers and the policy name, when a policy allowing other destinations blocks DNS", () => {
  show(
    mapData({
      pods: [
        ...mapData().pods,
        mapPod("kube-system", "coredns", {
          labels: { "k8s-app": "kube-dns" },
          dnsPolicy: "Default",
        }),
      ],
      services: [
        object("Service", "kube-system", "kube-dns", {
          selector: { "k8s-app": "kube-dns" },
          ports: [{ port: 53, protocol: "UDP" }],
        }),
      ],
      networkPolicies: [
        object("NetworkPolicy", "shop", "https-only", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Egress"],
          egress: [{ ports: [{ port: 443, protocol: "TCP" }] }],
        }),
      ],
    }),
  )
  const mark = screen.getByTitle(
    "Cluster DNS blocked (UDP): no egress rule allows it (shop/https-only)",
  )
  expect(mark.textContent).toBe(
    "DNS blocked (UDP): no egress rule allows it (shop/https-only)",
  )
  expect(mark.className).toContain("text-warning")
  expect(screen.getAllByText("DNS blocked")).toHaveLength(1)
})

it("marks DNS and other namespaces as not loaded on a map of one namespace only", () => {
  show(
    mapData({
      scope: "shop",
      pods: mapData().pods.filter(({ namespace }) => namespace === "shop"),
      namespaces: [{ kind: "Namespace", metadata: { name: "shop", uid: "s" } }],
    }),
  )
  const panel = select(/^Pod web: .*\(ok\)$/)
  const dns = within(panel).getByRole("heading", { name: "Cluster DNS" })
  expect(dns.parentElement?.textContent).toBe("Cluster DNSnot loaded")
  expect(within(panel).getAllByText("not loaded")).toHaveLength(3)
})

it("opens the policy list from the shield mark, proceeds to a selected workload, and returns", () => {
  const { onOpen } = show(
    mapData({
      networkPolicies: [
        webIngress,
        object("NetworkPolicy", "shop", "typo", {
          podSelector: { matchLabels: { app: "wbe" } },
        }),
      ],
    }),
  )
  // A policy that selects no Pods appears as a warning line on the card. Pressing opens the
  // details.
  const row = screen.getByTitle("NetworkPolicy typo: Selects no pods right now")
  fireEvent.click(row)
  expect(onOpen).toHaveBeenLastCalledWith({
    kind: NETWORK_POLICY_KIND,
    namespace: "shop",
    name: "typo",
  })

  fireEvent.click(button("Show NetworkPolicies in shop: web-ingress, typo"))
  const result = screen.getByRole("complementary", { name: "Policies in shop" })
  const list = within(result).getByRole("list", {
    name: "NetworkPolicies in shop",
  })
  expect(within(list).getByText("Selects app=web")).toBeTruthy()
  expect(within(list).getByText("Selects no pods right now")).toBeTruthy()
  fireEvent.click(within(list).getByTitle("Select Pod web"))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  expect(
    within(panel).getAllByRole("heading", { level: 3 })[0].textContent,
  ).toBe("web")
  fireEvent.click(button("Back to Policies in shop", panel))
  expect(
    screen.getByRole("complementary", { name: "Policies in shop" }),
  ).toBeTruthy()
})

it("can also open the policy list from the selection description, moving focus to the list heading", () => {
  show()
  const panel = select(/^Pod web: .*\(ok\)$/)
  const open = button("Policies (1)", panel)
  open.focus()
  fireEvent.click(open)
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 3, name: "Policies in shop" }),
  )
  // Not shown in a namespace without policies.
  const tool = select(/^Pod tool: .*\(ok\)$/)
  expect(
    within(tool).queryByRole("button", { name: /^Policies \(/ }),
  ).toBeNull()
})

it("writes on both the peer row and the map row mark when there are undeterminable ports besides allowed ones", () => {
  show(
    mapData({
      pods: mapData().pods.map((pod) => ({ ...pod, ips: ["10.42.0.9"] })),
      networkPolicies: [
        object("NetworkPolicy", "shop", "out", {
          podSelector: { matchLabels: { app: "web" } },
          policyTypes: ["Egress"],
          egress: [
            {
              to: [{ podSelector: { matchLabels: { app: "api" } } }],
              ports: [{ port: 80 }],
            },
            { to: [{ ipBlock: { cidr: "0.0.0.0/0" } }] },
          ],
        }),
      ],
    }),
  )
  const panel = select(/^Pod web: .*\(ok\)$/)
  const maybe = "cannot tell for other ports: ipBlock rule"
  const peer = button(`shop/api, TCP 80, ${maybe}`, panel)
  expect(within(peer).getByText(maybe)).toBeTruthy()
  expect(
    screen.getByTitle(`To this: allowed on TCP 80 (shop/out); ${maybe}`),
  ).toBeTruthy()
})

it("does not re-examine Service ports on a re-read where only Restarts changed, and does when the Service changes", () => {
  const { reload } = show()
  const panel = select(/^Pod web: .*\(ok\)$/)
  const calls = () => vi.mocked(serviceReach).mock.calls.length
  const before = calls()
  const restarted = mapData().pods.map((pod) => ({ ...pod, restarts: "1" }))
  reload(mapData({ pods: restarted }))
  expect(calls()).toBe(before)
  reload(mapData({ pods: restarted, services: [service(80)] }))
  expect(calls()).toBeGreaterThan(before)
  expect(within(panel).getByText("web:80 → 80: allowed")).toBeTruthy()
})

it("does not treat the list as empty on a re-read that could not read NetworkPolicy, and writes the gap for what was read", () => {
  const { reload } = show()
  fireEvent.click(button("Show NetworkPolicies in shop: web-ingress"))
  const result = screen.getByRole("complementary", { name: "Policies in shop" })
  const text = () => result.textContent
  expect(text()).not.toContain("could be read")
  const failed = (partial: boolean) => [
    { kind: "NetworkPolicy", reason: "forbidden", partial },
  ]
  const none =
    "Cannot tell which NetworkPolicies are in shop: not all of them could be read"
  reload(mapData({ networkPolicies: [], failed: failed(false) }))
  expect(text()).toContain(none)
  reload(mapData({ networkPolicies: [], truncated: ["NetworkPolicy"] }))
  expect(text()).toContain(none)
  expect(text()).not.toContain("No NetworkPolicy in")
  reload(mapData({ truncated: ["NetworkPolicy"], failed: failed(true) }))
  expect(text()).toContain("Not all NetworkPolicies could be read.")
  expect(within(result).getByText("Selects app=web")).toBeTruthy()
  reload(mapData({ truncated: ["Pod"] }))
  expect(text()).toContain("Not all pods and workloads could be read.")
  reload(mapData({ networkPolicies: [] }))
  expect(text()).toContain("No NetworkPolicy in shop")
})

it("moves focus to the heading even when Why disappears while the row remains", () => {
  const cron = (name: string, ips: string[]) =>
    mapPod("ops", name, {
      labels: { app: name },
      ips,
      owner: { kind: "Tool", name: "tool", uid: "tool", apiVersion: "x/v1" },
    })
  const policy = object("NetworkPolicy", "shop", "in", {
    podSelector: { matchLabels: { app: "web" } },
    policyTypes: ["Ingress"],
    ingress: [{ from: [{ ipBlock: { cidr: "10.0.0.0/8" } }] }],
  })
  const withPeers = (...pods: ClusterMapData["pods"]) =>
    mapData({
      pods: [mapPod("shop", "web", { labels: { app: "web" } }), ...pods],
      networkPolicies: [policy],
    })
  const inside = cron("a", ["10.0.0.9"])
  const { reload } = show(withPeers(inside, cron("b", ["192.168.0.9"])))
  const panel = select(/^Pod web: .*\(ok\)$/)
  button("Why: ops/tool (inbound)", panel).focus()
  reload(withPeers(inside))
  expect(button(/^ops\/tool, ipBlock rule/, panel)).toBeTruthy()
  expect(
    within(panel).queryByRole("button", { name: /^Why: ops\/tool/ }),
  ).toBeNull()
  expect(document.activeElement).toBe(
    within(panel).getByRole("heading", { level: 3 }),
  )
})

it("collapses Service ports at 3, and moves focus to the heading when the count drops and the button disappears", () => {
  const ports = (count: number) =>
    mapData({
      services: [
        object("Service", "shop", "web", {
          selector: { app: "web" },
          ports: Array.from({ length: count }, (_, index) => ({
            port: 81 + index,
          })),
        }),
      ],
    })
  const { reload } = show(ports(4))
  const panel = select(/^Pod web: .*\(ok\)$/)
  const lines = () => within(panel).queryAllByText(/^web:8\d → 8\d: blocked$/)
  expect(lines()).toHaveLength(3)
  const more = button("Show 1 more port: shop/api (inbound)", panel)
  fireEvent.click(more)
  expect(lines()).toHaveLength(4)
  expect(more.textContent).toBe("Show fewer")
  more.focus()
  reload(ports(3))
  expect(lines()).toHaveLength(3)
  expect(document.activeElement).toBe(
    within(panel).getByRole("heading", { level: 3 }),
  )
})

it("collapses Why rules at 5 and can open the rest", () => {
  show(
    mapData({
      networkPolicies: [
        object("NetworkPolicy", "shop", "many", {
          podSelector: { matchLabels: { app: "web" } },
          policyTypes: ["Ingress"],
          ingress: Array.from({ length: 6 }, (_, index) => ({
            from: [{ podSelector: { matchLabels: { app: `x${index}` } } }],
          })),
        }),
      ],
    }),
  )
  const panel = openWhy()
  const rules = () => within(panel).queryAllByText(/^Rule \d$/)
  expect(rules()).toHaveLength(5)
  fireEvent.click(
    button("Show 1 more rule: shop/many, ingress, tool to web", panel),
  )
  expect(rules()).toHaveLength(6)
})

it("collapses Why reasons at 3 and can open the rest", () => {
  show(
    mapData({
      pods: [
        mapPod("shop", "web", { labels: { app: "web" } }),
        ...["a", "b", "c", "d"].map((app) =>
          mapPod("ops", app, {
            labels: { app },
            owner: {
              kind: "Tool",
              name: "tool",
              uid: "tool",
              apiVersion: "x/v1",
            },
          }),
        ),
      ],
      networkPolicies: [
        object("NetworkPolicy", "shop", "in", {
          podSelector: { matchLabels: { app: "web" } },
          policyTypes: ["Ingress"],
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {},
                  podSelector: { matchLabels: { app: "x" } },
                },
              ],
            },
          ],
        }),
      ],
    }),
  )
  const panel = openWhy()
  const examples = () => within(panel).queryAllByText(/^Example: /)
  expect(examples()).toHaveLength(3)
  fireEvent.click(button("Show 1 more reason: ops/tool (inbound)", panel))
  expect(examples()).toHaveLength(4)
})

it("lists the ports each side allows for a peer whose ports do not overlap", () => {
  show(
    mapData({
      networkPolicies: [
        webIngress,
        object("NetworkPolicy", "shop", "out", {
          podSelector: { matchLabels: { app: "api" } },
          policyTypes: ["Egress"],
          egress: [{ ports: [{ port: 443 }] }],
        }),
      ],
    }),
  )
  const panel = select(/^Pod web: .*\(ok\)$/)
  fireEvent.click(button("Show blocked (inbound)", panel))
  fireEvent.click(button("Why: shop/api (inbound)", panel))
  const title = within(panel).getByText("No port is allowed on both sides")
  expect(title.parentElement?.textContent).toBe(
    "No port is allowed on both sidesEgress allows TCP 443 (shop/out)Ingress allows TCP 80 (shop/web-ingress)",
  )
})

const LABELLED = ["ops", "shop"].map((name) => ({
  kind: "Namespace",
  metadata: {
    name,
    uid: name,
    labels: { "kubernetes.io/metadata.name": name },
  },
}))

it("creates a draft by choosing a port from Why on a Blocked peer, and passes the text to the add-resource pane", () => {
  const { onDraft } = show(
    mapData({
      namespaces: LABELLED,
      pods: mapData().pods.map((pod) =>
        pod.name === "web"
          ? { ...pod, ports: [{ name: "http", port: 8080, protocol: "TCP" }] }
          : pod,
      ),
    }),
  )
  const panel = openWhy()
  const toggle = button("Draft a policy: ops/tool (inbound)", panel)
  expect(within(panel).queryByRole("combobox")).toBeNull()
  fireEvent.click(toggle)
  expect(toggle.getAttribute("aria-expanded")).toBe("true")
  const port = within(panel).getByRole<HTMLSelectElement>("combobox", {
    name: "Port to allow",
  })
  expect([...port.options].map(({ text }) => text)).toEqual([
    "TCP 8080 (http)",
    "Other port…",
  ])
  expect(
    within(panel).getByRole("list", { name: "Effects of the draft" })
      .textContent,
  ).toContain("ops/tool to shop/web: TCP 8080")

  // For an undeclared port, write the number.
  fireEvent.change(port, { target: { value: "other" } })
  expect(
    within(panel).queryByRole("list", { name: "Effects of the draft" }),
  ).toBeNull()
  const number = within(panel).getByRole("textbox", { name: "Port number" })
  fireEvent.change(number, { target: { value: "70000" } })
  expect(number.getAttribute("aria-invalid")).toBe("true")
  expect(
    document.getElementById(number.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toBe("Port number must be a number from 1 to 65535")
  fireEvent.change(number, { target: { value: "9090" } })
  fireEvent.click(button("Open ingress draft: ops/tool (inbound)", panel))
  expect(onDraft).toHaveBeenCalledTimes(1)
  expect(onDraft.mock.calls[0][0]).toMatchObject({
    manifest: {
      kind: "NetworkPolicy",
      metadata: { name: "allow-tool-to-web-9090-ingress", namespace: "shop" },
      spec: { ingress: [{ ports: [{ protocol: "TCP", port: 9090 }] }] },
    },
    removed: [],
    notes: [
      "This policy allows TCP 9090 from ops/tool to shop/web on the ingress side, in namespace shop.",
    ],
  })
})

it("offers no draft when a namespace is selected, because the sender or receiver is not a single one", () => {
  show()
  const panel = select(/^Namespace shop/)
  const why = within(panel).queryAllByRole("button", { name: /^Why/ })
  expect(why.length).toBeGreaterThan(0)
  fireEvent.click(why[0])
  expect(within(panel).queryByRole("button", { name: /^Draft/ })).toBeNull()
})
