import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRelated } from "@/adapter/in/hooks/useRelated"
import {
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

afterEach(cleanup)

const WIDGET: ResourceKind = {
  group: "example.com",
  version: "v1",
  plural: "widgets",
  kind: "Widget",
  namespaced: true,
  label: "Widget",
}
const READ: DetailContext["kindList"] = { unread: false, error: "", failed: [] }

const owner = (
  apiVersion: string,
  kind: string,
  name: string,
  main = false,
) => ({
  apiVersion,
  kind,
  name,
  uid: `uid-${name}`,
  controller: main,
})
const dep = (main = false) => owner("apps/v1", "Deployment", "dep", main)
const rs = owner("apps/v1", "ReplicaSet", "rs", true)
const podOwnedBy = (...ownerReferences: object[]) => ({
  metadata: { name: "pod", namespace: "shop", uid: "uid-pod", ownerReferences },
})

// objects are objects by "Kind/name". Missing ones are 404. lists are list rows per kind.
function start(
  object: unknown,
  objects: Record<string, object>,
  lists: Record<string, object[]> = {},
  first: Partial<DetailContext> = {},
) {
  const sent: string[] = []
  const api = {
    readObject: async (_id: string, { kind, namespace, name }: ResourceRef) => {
      sent.push(`get ${kind.kind} ${namespace}/${name}`)
      const found = objects[`${kind.kind}/${name}`]
      return found
        ? { kind: "read", readAt: 1, object: found }
        : { kind: "refused", code: 404, error: "no", retryable: false }
    },
    readObjects: async (_id: string, kind: ResourceKind) => {
      sent.push(`list ${kind.kind}`)
      return {
        kind: "read",
        readAt: 1,
        table: {
          columns: ["Name"],
          truncated: kind.kind === "ConfigMap",
          rows: (lists[kind.kind] ?? []).map((row) => {
            const { name } = (row as { metadata: { name: string } }).metadata
            return {
              key: name,
              name,
              namespace: "shop",
              cells: [],
              object: row,
            }
          }),
        },
      }
    },
  }
  const context = {
    api,
    connectionId: "c",
    target: { kind: POD_KIND, namespace: "shop", name: "pod" },
    object,
    kinds: [...RESOURCE_KINDS, WIDGET],
    kindList: READ,
    tab: "related",
    visible: true,
    reconnects: 0,
    refusals: new Map(),
    brief: (reason: string) => reason,
    ...first,
  } as unknown as DetailContext
  const hook = renderHook((props: DetailContext) => useRelated(props), {
    initialProps: context,
  })
  const lines = () =>
    hook.result.current?.value?.rows.map(
      ({ level, ref, problem }) =>
        `${level} ${ref.kind}/${ref.name}${problem && `: ${problem}`}`,
    )
  return { ...hook, context, sent, lines }
}
const settle = () => act(async () => new Promise((done) => setTimeout(done)))

const REPLICA_SET = {
  metadata: { uid: "uid-rs", ownerReferences: [dep(true)] },
}
const DEPLOYMENT = { metadata: { uid: "uid-dep" } }

it("follows owners upward and lists from the top parent in order, reading in the same namespace", async () => {
  const { lines, sent } = start(podOwnedBy(rs), {
    "ReplicaSet/rs": REPLICA_SET,
    "Deployment/dep": DEPLOYMENT,
  })
  await settle()
  expect(lines()).toEqual(["1 Deployment/dep", "2 ReplicaSet/rs", "3 Pod/pod"])
  expect(sent).toContain("get ReplicaSet shop/rs")
  expect(sent).toContain("get Deployment shop/dep")
})

it("stops there with a reason for a different object of the same name, a missing one or a kind not in the list", async () => {
  for (const [from, objects, first] of [
    [
      rs,
      {
        "ReplicaSet/rs": { metadata: { ...REPLICA_SET.metadata, uid: "new" } },
      },
      "1 ReplicaSet/rs: A different ReplicaSet with this name now exists",
    ],
    [rs, {}, "1 ReplicaSet/rs: Not found"],
    [
      owner("other.io/v1", "Gadget", "g", true),
      {},
      "1 Gadget/g: The cluster does not list the kind Gadget",
    ],
  ] as const) {
    const { lines, unmount } = start(podOwnedBy(from), objects)
    await settle()
    expect(lines()).toEqual([first, "2 Pod/pod"])
    unmount()
  }
})

it("does not call an owner in a group whose kinds could not be read a kind not in the cluster", async () => {
  const { lines } = start(
    podOwnedBy(owner("other.io/v1", "Gadget", "g", true)),
    {},
    {},
    {
      kindList: {
        ...READ,
        failed: [{ groupVersion: "other.io/v1", reason: "timed out" }],
      },
    },
  )
  await settle()
  expect(lines()?.[0]).toBe("1 Gadget/g: timed out")
})

it("follows at most 5 parents and reports that", async () => {
  const names = [0, 1, 2, 3, 4, 5]
  const { lines, result } = start(
    podOwnedBy(owner("example.com/v1", "Widget", "w0", true)),
    Object.fromEntries(
      names.map((at) => [
        `Widget/w${at}`,
        {
          metadata: {
            uid: `uid-w${at}`,
            ownerReferences: [
              owner("example.com/v1", "Widget", `w${at + 1}`, true),
            ],
          },
        },
      ]),
    ),
  )
  await settle()
  expect(lines()?.length).toBe(6)
  expect(lines()?.[0]).toBe("1 Widget/w4")
  expect(result.current?.value?.notes).toContain("Only 5 parents are followed.")
})

it("places other owners before the chain, without duplicating those in the chain", async () => {
  const widget = owner("example.com/v1", "Widget", "w")
  const { lines, sent, result } = start(podOwnedBy(rs, dep(), widget), {
    "ReplicaSet/rs": REPLICA_SET,
    "Deployment/dep": DEPLOYMENT,
    "Widget/w": { metadata: { uid: "uid-w" } },
  })
  await settle()
  expect(lines()).toEqual([
    "1 Widget/w",
    "1 Deployment/dep",
    "2 ReplicaSet/rs",
    "3 Pod/pod",
  ])
  expect(
    result.current?.value?.rows.map(({ aside }) => aside === true),
  ).toEqual([true, false, false, false])
  expect(
    sent.filter((entry) => entry.includes("Deployment shop")),
  ).toHaveLength(1)
})

it("does not list a parent again as a child even if owner references form a loop", async () => {
  const { lines } = start(
    podOwnedBy(rs),
    {
      "ReplicaSet/rs": {
        metadata: {
          uid: "uid-rs",
          ownerReferences: [owner("v1", "Pod", "pod", true)],
        },
      },
    },
    {
      ReplicaSet: [
        {
          metadata: {
            name: "rs",
            uid: "uid-rs",
            ownerReferences: [{ uid: "uid-pod" }],
          },
        },
      ],
    },
  )
  await settle()
  expect(lines()).toEqual(["1 ReplicaSet/rs", "2 Pod/pod"])
})

it("reports that custom resources are unchecked when not all of the list of kinds can be read, and re-reads once read", async () => {
  const lists = {
    Widget: [
      {
        metadata: {
          name: "w",
          uid: "uid-w",
          ownerReferences: [{ uid: "uid-pod" }],
        },
      },
    ],
  }
  const { lines, result, rerender, context, sent } = start(
    podOwnedBy(),
    { "Widget/w": { metadata: { uid: "uid-w" } } },
    lists,
    {
      kinds: RESOURCE_KINDS,
      kindList: { unread: true, error: "discovery is forbidden", failed: [] },
    },
  )
  await settle()
  expect(lines()).toEqual(["1 Pod/pod"])
  expect(result.current?.value?.unchecked).toMatchObject([
    { scope: "custom", reason: "discovery is forbidden" },
  ])
  expect(result.current?.value?.notes).toEqual([
    "Only the first 5,000 ConfigMap resources were read. Some ConfigMap resources are not shown.",
  ])

  rerender({ ...context, kinds: [...RESOURCE_KINDS, WIDGET], kindList: READ })
  await settle()
  expect(lines()).toEqual(["1 Pod/pod", "2 Widget/w"])
  expect(result.current?.value?.unchecked).toEqual([])

  // If the searchable kinds do not change, does not re-read.
  const count = sent.length
  rerender({
    ...context,
    kinds: [...RESOURCE_KINDS, WIDGET],
    kindList: { ...READ },
  })
  await settle()
  expect(sent.length).toBe(count)
})

it("does not report it could not check when a group never searched cannot be read", async () => {
  const { result } = start(
    podOwnedBy(),
    {},
    {},
    {
      kindList: {
        ...READ,
        failed: [
          { groupVersion: "metrics.k8s.io/v1beta1", reason: "unavailable" },
          { groupVersion: "example.com/v1", reason: "timed out" },
        ],
      },
    },
  )
  await settle()
  expect(result.current?.value?.unchecked).toEqual([
    { what: "example.com/v1", reason: "timed out", scope: "group" },
  ])
})

it("returns the number of kinds searched and statuses read only while reading", async () => {
  const child = {
    metadata: {
      name: "child",
      uid: "uid-child",
      ownerReferences: [{ uid: "uid-pod" }],
    },
  }
  let holding = "Job"
  let release = () => {}
  const hold = async (kind: string) => {
    if (kind === holding)
      await new Promise<void>((resolve) => {
        release = resolve
      })
  }
  const { api } = start(podOwnedBy(), {}, {}).context
  const { result } = start(podOwnedBy(), {}, {}, {
    api: {
      readObjects: async (_: string, kind: ResourceKind) => {
        await hold(kind.kind)
        const read = await api.readObjects("c", kind, { fields: [] })
        return kind.kind === "ConfigMap" && read.kind === "read"
          ? {
              ...read,
              table: {
                ...read.table,
                rows: [
                  {
                    key: "child",
                    name: "child",
                    namespace: "shop",
                    cells: [],
                    object: child,
                  },
                ],
              },
            }
          : read
      },
      readObject: async () => {
        await hold("status")
        return { kind: "read", readAt: 1, object: child }
      },
    },
  } as unknown as Partial<DetailContext>)
  await settle()
  const kinds = result.current?.progress
  expect(kinds?.step).toBe("kinds")
  expect(kinds?.total).toBeGreaterThan(10)
  expect(kinds?.done).toBe((kinds?.total ?? 0) - 1)
  holding = "status"
  await act(async () => release())
  await settle()
  expect(result.current?.progress).toEqual({
    step: "status",
    done: 0,
    total: 1,
  })
  await act(async () => release())
  await settle()
  expect(result.current).toMatchObject({ loading: false, progress: null })
})
