import { expect, it } from "vitest"
import {
  comparable,
  comparableSides,
  comparedPair,
} from "@/domain/compare-manifests"
import { LAST_APPLIED } from "@/domain/manifest"
import { POD_KIND, RESOURCE_KINDS, SERVICE_KIND } from "@/domain/resource"

const SECRET_KIND = RESOURCE_KINDS.find(({ kind }) => kind === "Secret")
if (!SECRET_KIND) throw new Error("the Secret is missing")

const secret = (data: Record<string, string>, applied?: string) => ({
  apiVersion: "v1",
  kind: "Secret",
  metadata: {
    name: "db",
    ...(applied ? { annotations: { [LAST_APPLIED]: applied } } : {}),
  },
  data,
})

it("keeps only per-key results for a Secret, leaving no values anywhere", () => {
  const pair = comparedPair(
    SECRET_KIND,
    secret({ a: "c2FtZQ==", b: "b2xkLXZhbHVl", d: "aGVyZQ==" }, "plain-text"),
    secret({ a: "c2FtZQ==", b: "bmV3LXZhbHVl", c: "dGhlcmU=" }),
  )
  expect(pair.keys).toEqual([
    { name: "a", state: "same" },
    { name: "b", state: "different" },
    { name: "c", state: "missing-here" },
    { name: "d", state: "missing-there" },
  ])
  const written = [
    pair,
    comparable(pair.own, true),
    comparable(pair.own, false),
    comparable(pair.other, true),
  ]
  for (const value of [
    "c2FtZQ==",
    "b2xkLXZhbHVl",
    "bmV3LXZhbHVl",
    "aGVyZQ==",
    "dGhlcmU=",
    "plain-text",
  ])
    expect(JSON.stringify(written)).not.toContain(value)
})

it("compares a Secret without keys too", () => {
  expect(comparedPair(SECRET_KIND, { kind: "Secret" }, null).keys).toEqual([])
})

it("removes fields added by the cluster and returns their names. With all, shows everything", () => {
  const service = {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: "web", uid: "u1", resourceVersion: "7" },
    spec: { clusterIP: "10.0.0.1", ports: [{ port: 80, nodePort: 30080 }] },
    status: { loadBalancer: {} },
  }
  expect(comparedPair(SERVICE_KIND, service, service).keys).toBeNull()
  const { object, removed } = comparable(service, false)
  expect(object).toEqual({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: "web" },
    spec: { ports: [{ port: 80 }] },
  })
  expect(removed).toEqual(
    expect.arrayContaining([
      "status",
      "metadata.uid",
      "metadata.resourceVersion",
      "spec.clusterIP",
      "spec.ports.nodePort",
    ]),
  )
  expect(comparable(service, true)).toEqual({ object: service, removed: [] })
  expect(comparedPair(POD_KIND, service, null).other).toBeNull()
})

it("does not diff the reselected namespace and name, and returns that they were removed. With all, keeps them", () => {
  const web = (namespace: string, name: string) => ({
    kind: "Service",
    metadata: { name, namespace, labels: { app: "web" } },
    spec: { ports: [{ port: 80 }] },
  })
  const moved = comparableSides(web("a", "web"), web("b", "web"), false)
  expect(moved.before).toEqual(moved.after)
  expect(moved.before).toMatchObject({
    metadata: { name: "web", labels: { app: "web" } },
  })
  expect(moved.removed).toEqual(["metadata.namespace"])
  expect(
    comparableSides(web("a", "web"), web("b", "web2"), false).removed,
  ).toEqual(["metadata.name", "metadata.namespace"])
  const all = comparableSides(web("a", "web"), web("b", "web"), true)
  expect(all.before).toEqual(web("a", "web"))
  expect(all.removed).toEqual([])
})
