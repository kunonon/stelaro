import { expect, it } from "vitest"
import { normalIp, ownersOf } from "@/domain/ip-owner"
import { NODE_KIND, POD_KIND, SERVICE_KIND } from "@/domain/resource"

const row = (name: string, object: unknown) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object,
})

it("turns only IP addresses into a comparable form", () => {
  expect(normalIp("10.42.1.17")).toBe("10.42.1.17")
  expect(normalIp("FD00:0:0::1")).toBe("fd00::1")
  for (const text of [
    "",
    "10.42.1",
    "10.42.1.256",
    "10.42.1.017",
    "10.42.1.17.",
    "10.42.1.17:80",
    "nginx:1",
    "::1%eth0",
    "web",
  ])
    expect(normalIp(text), text).toBeNull()
})

it("compares Pods by exact match of podIP and podIPs, and tells apart finished and hostNetwork Pods", () => {
  const rows = [
    row("a", { status: { phase: "Running", podIP: "10.0.0.1" } }),
    row("b", { status: { phase: "Running", podIP: "10.0.0.17" } }),
    row("job", { status: { phase: "Succeeded", podIP: "10.0.0.1" } }),
    row("dual", {
      status: { podIP: "10.0.0.9", podIPs: [{ ip: "10.0.0.1" }] },
    }),
    row("host", { spec: { hostNetwork: true }, status: { podIP: "10.0.0.1" } }),
    row("none", {}),
  ]
  expect(
    ownersOf("10.0.0.1", POD_KIND, rows).map(({ name, matched, finished }) => [
      name,
      matched,
      finished,
    ]),
  ).toEqual([
    ["a", ["Pod IP"], false],
    ["job", ["Pod IP"], true],
    ["dual", ["Pod IP"], false],
    ["host", ["Host network"], false],
  ])
})

it("adds the name of the matching field for Services and Nodes", () => {
  const service = row("web", {
    spec: {
      clusterIP: "10.96.0.1",
      clusterIPs: ["10.96.0.1", "fd00::1"],
      externalIPs: ["1.2.3.4"],
    },
    status: { loadBalancer: { ingress: [{ ip: "1.2.3.4" }] } },
  })
  const matched = (ip: string) =>
    ownersOf(ip, SERVICE_KIND, [service]).map((owner) => owner.matched)
  expect(matched("10.96.0.1")).toEqual([["Cluster IP"]])
  expect(matched("fd00::1")).toEqual([["Cluster IP"]])
  expect(matched("1.2.3.4")).toEqual([["External IP", "Load balancer IP"]])
  expect(matched("10.96.0.10")).toEqual([])
  expect(
    ownersOf("172.18.0.2", NODE_KIND, [
      row("n1", {
        status: {
          addresses: [
            { type: "InternalIP", address: "172.18.0.2" },
            { type: "Hostname", address: "n1" },
          ],
        },
      }),
    ])[0].matched,
  ).toEqual(["InternalIP"])
})
