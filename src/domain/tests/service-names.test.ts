import { expect, it } from "vitest"
import { hostAliasIp, namePlan } from "@/domain/service-names"

const pod = (spec: object = {}) => ({
  metadata: { name: "web", namespace: "shop" },
  spec,
})

// Lists the lookup candidates in order as "hostname.service.namespace". Names not inside the
// cluster are -.
const order = (host: string, spec?: object) =>
  namePlan(host, pod(spec)).candidates.map(({ ref }) =>
    ref
      ? [ref.hostname, ref.service, ref.namespace].filter(Boolean).join(".")
      : "-",
  )

it("short names are in your namespace; two-part names are read two ways", () => {
  expect(order("api")).toEqual(["api.shop", "-", "-", "-"])
  // db-0 behind the Service db in your own namespace, and the Service db-0 in namespace db.
  expect(order("db-0.db")).toEqual(["db-0.db.shop", "db-0.db", "-", "-"])
  // The Service web in a namespace named svc is also looked up first.
  expect(order("api.web.svc")).toEqual(["-", "api.web.svc", "api.web", "-"])
  expect(order("api.web.svc.cluster.local")).toEqual(["-", "-", "-", "api.web"])
})

it("names ending with . get no search domains", () => {
  expect(order("api.web.svc.cluster.local.")).toEqual(["api.web"])
  expect(order("api.")).toEqual(["-"])
})

it("names with ndots or more . are looked up as written first", () => {
  const spec = { dnsConfig: { options: [{ name: "ndots", value: "1" }] } }
  expect(namePlan("api.web", pod(spec)).candidates[0].searched).toBe(false)
  expect(order("api.web", spec)).toEqual(["-", "api.web.shop", "api.web", "-"])
})

it.each([
  [{}, "cluster"],
  [{ dnsPolicy: "ClusterFirst", hostNetwork: true }, "node"],
  [{ hostNetwork: true }, "node"],
  [{ dnsPolicy: "ClusterFirstWithHostNet", hostNetwork: true }, "cluster"],
  [{ dnsPolicy: "Default" }, "node"],
  [{ dnsPolicy: "None" }, "custom"],
])("how %o looks up Pod names is %s", (spec, resolver) => {
  expect(namePlan("api", pod(spec)).resolver).toBe(resolver)
})

it("with dnsPolicy None, uses only dnsConfig search domains, with ndots defaulting to 1", () => {
  const spec = {
    dnsPolicy: "None",
    dnsConfig: {
      nameservers: ["10.43.0.10"],
      searches: ["Web.svc.cluster.local."],
    },
  }
  expect(order("api", spec)).toEqual(["api.web", "-"])
  expect(namePlan("api", pod(spec))).toMatchObject({
    ndots: 1,
    nameservers: ["10.43.0.10"],
  })
})

it("a written non-cluster.local domain is used and treated as unverifiable", () => {
  expect(namePlan("api.web.svc.corp.example", pod())).toMatchObject({
    domain: "corp.example",
    domainUnsure: true,
    internal: true,
  })
  expect(namePlan("www.example.com", pod())).toMatchObject({
    internal: false,
    writtenNamespace: "com",
  })
})

it("names written in hostAliases resolve to that IP", () => {
  const spec = { hostAliases: [{ ip: "10.0.0.9", hostnames: ["Legacy"] }] }
  expect(hostAliasIp("legacy", pod(spec))).toBe("10.0.0.9")
  expect(hostAliasIp("api", pod(spec))).toBe("")
})

it("marks candidates using dnsConfig search domains outside the cluster, and ones read as namespace svc", () => {
  const spec = {
    dnsConfig: { searches: ["corp.example", "web.svc.cluster.local"] },
  }
  const outside = (host: string) =>
    namePlan(host, pod(spec)).candidates.flatMap((entry) => entry.outside || [])
  expect(outside("api")).toEqual(["corp.example"])
  expect(outside("api.shop.svc.cluster.local")).toEqual([])
  const unlikely = (host: string) =>
    namePlan(host, pod()).candidates.flatMap(({ ref, unlikely }) =>
      unlikely ? [ref?.namespace] : [],
    )
  expect(unlikely("api.shop.svc")).toEqual(["svc"])
  // A name writing the namespace svc literally.
  expect(unlikely("api.svc")).toEqual([])
})
