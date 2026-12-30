import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useIpOwner } from "@/adapter/in/hooks/useIpOwner"
import type { ResourceTable } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

type Objects = Record<string, unknown>
type Answer = ReadOutcome<{ table: ResourceTable }>

const read = (objects: Objects, truncated = false): Answer => ({
  kind: "read",
  readAt: 0,
  table: {
    columns: [],
    rows: Object.entries(objects).map(([name, object]) => ({
      key: name,
      name,
      namespace: "shop",
      cells: [],
      object,
    })),
    truncated,
  },
})
const refused = (code: number | null, error = "forbidden"): Answer => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const NOTHING = read({})
const pod = (podIP: string, phase = "Running", more: object = {}) => ({
  status: { podIP, phase, ...more },
})

// Keys of answers are "plural kind", "plural kind?selector" and "namespace/plural kind". Returns an
// empty list if absent.
async function search(
  answers: Record<string, Answer>,
  namespaces: readonly string[] = [],
) {
  const calls: string[] = []
  const api: Pick<ClusterApi, "readObjects"> = {
    readObjects: async (_id, kind, { namespace, fieldSelector }) => {
      const call = `${namespace ? `${namespace}/` : ""}${kind.plural}${fieldSelector ? `?${fieldSelector}` : ""}`
      calls.push(call)
      return answers[call] ?? NOTHING
    },
  }
  const { result } = renderHook(() =>
    useIpOwner(api, "c1", "10.0.0.1", namespaces, true, 0),
  )
  await waitFor(() => expect(result.current.value).not.toBeNull())
  const found = result.current.value
  if (!found) throw new Error("not read")
  return { found, calls }
}

it("reads Pods filtered by podIP and does not read all Pods if found; separates finished Pods and puts hostNetwork Pods last", async () => {
  const { found, calls } = await search({
    "pods?status.podIP=10.0.0.1": read({
      host: { ...pod("10.0.0.1"), spec: { hostNetwork: true } },
      web: pod("10.0.0.1"),
      job: pod("10.0.0.1", "Failed"),
    }),
  })
  expect(calls).toEqual(["pods?status.podIP=10.0.0.1", "services", "nodes"])
  expect(found.owners.map(({ name }) => name)).toEqual(["web", "host"])
  expect(found.finished.map(({ name }) => name)).toEqual(["job"])
  expect(found.checked).toEqual(
    ["Pod", "Service", "Node"].map((kind) => ({ kind, only: [] })),
  )
  expect(found.unchecked).toEqual([])
})

it("reads all Pods and also checks the second IP when there is no current owner, and adds the range if cut off at the limit", async () => {
  const { found, calls } = await search({
    pods: read(
      { dual: pod("fd00::1", "Running", { podIPs: [{ ip: "10.0.0.1" }] }) },
      true,
    ),
    services: read({}, true),
  })
  expect(calls).toContain("pods")
  expect(found.owners.map(({ name }) => name)).toEqual(["dual"])
  expect(found.partly).toEqual([
    "Only the first 5,000 Pods were checked.",
    "Only the first 5,000 Services were checked.",
  ])
})

it("checks only the given namespaces when all namespaces are refused, and does not count unreadable kinds as checked", async () => {
  const { found, calls } = await search(
    {
      "pods?status.podIP=10.0.0.1": refused(403),
      pods: refused(403),
      services: refused(403),
      nodes: refused(403, "nodes is forbidden"),
      "ops/services": refused(403, "no services in ops"),
    },
    ["shop", "ops"],
  )
  expect(calls).toContain("shop/pods?status.podIP=10.0.0.1")
  expect(found.owners).toEqual([])
  expect(found.checked).toEqual([
    { kind: "Pod", only: ["shop", "ops"] },
    { kind: "Service", only: ["shop"] },
  ])
  expect(found.partly).toEqual([
    "Only Pods in these namespaces were read: shop, ops.",
    "Only Services in namespace shop were read.",
  ])
  expect(found.unchecked).toEqual([
    { what: "Services in ops", reason: "no services in ops" },
    { what: "Nodes", reason: "nodes is forbidden" },
  ])
})

it("checks the second IP within what was read even when only some namespaces are readable", async () => {
  const both = pod("fd00::1", "Running", {
    podIPs: [{ ip: "fd00::1" }, { ip: "10.0.0.1" }],
  })
  const { found, calls } = await search(
    {
      "pods?status.podIP=10.0.0.1": refused(403),
      "ops/pods?status.podIP=10.0.0.1": refused(403, "no pods in ops"),
      pods: refused(403),
      "shop/pods": read({ dual: both }),
    },
    ["shop", "ops"],
  )
  expect(calls).not.toContain("ops/pods")
  expect(found.owners.map(({ name }) => name)).toEqual(["dual"])
  expect(found.partly).toEqual(["Only Pods in namespace shop were read."])
  expect(found.unchecked).toEqual([
    { what: "Pods in ops", reason: "no pods in ops" },
  ])
})

it("returns the refusal reason as is when there is no namespace to use", async () => {
  const { found } = await search({
    "pods?status.podIP=10.0.0.1": refused(403),
    services: refused(500, "boom"),
    nodes: refused(null, "timeout"),
  })
  expect(found.checked).toEqual([])
  expect(found.unchecked.map(({ reason }) => reason)).toEqual([
    "forbidden",
    "boom",
    "timeout",
  ])
})

it.each([
  ["is cut off at the limit", read({}, true)],
  ["cannot be read", refused(500, "boom")],
])(
  "keeps a finished Pod found by podIP even when the list of all Pods %s",
  async (_how, pods) => {
    const { found } = await search({
      "pods?status.podIP=10.0.0.1": read({ job: pod("10.0.0.1", "Succeeded") }),
      pods,
    })
    expect(found.owners).toEqual([])
    expect(found.finished.map(({ name }) => name)).toEqual(["job"])
    if (pods.kind === "read") return
    expect(found.checked).toEqual(
      ["Service", "Node"].map((kind) => ({ kind, only: [] })),
    )
    expect(found.unchecked).toEqual([
      { what: "Pods by their second IP", reason: "boom" },
    ])
  },
)
