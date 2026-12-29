import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  KEY_CHECK_LIMIT,
  useRestartability,
} from "@/adapter/in/hooks/useRestartability"
import type { ResourceKind, ResourceRef } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const deployment = (name: string, spec: object) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name, namespace: "shop", uid: name },
  spec: {
    replicas: 1,
    template: { spec: { containers: [{ name: "app" }], ...spec } },
  },
})
const secretEnv = (...refs: [string, string][]) => ({
  containers: [
    {
      name: "app",
      env: refs.map(([name, key]) => ({
        name: "A",
        valueFrom: { secretKeyRef: { name, key } },
      })),
    },
  ],
})
const named = (...names: string[]) =>
  names.map((name) => ({ metadata: { name } }))

function setup(
  objects: Record<string, { metadata: { name: string } }[] | "forbidden">,
  scope: string | null = "shop",
  missing: Record<string, string[]> = {},
  // Does not respond to Secret checks beyond this count.
  answered = Number.POSITIVE_INFINITY,
) {
  const calls: { kind: string; fields: readonly string[] }[] = []
  const checked: string[] = []
  const api = {
    readObjects: async (
      _: string,
      { kind, namespaced }: ResourceKind,
      { fields }: { fields: readonly string[] },
    ) => {
      calls.push({ kind, fields })
      const found = objects[kind] ?? []
      if (found === "forbidden")
        return {
          kind: "refused",
          code: 403,
          error: `${kind} is forbidden`,
          retryable: false,
        }
      return {
        kind: "read",
        readAt: 1,
        table: {
          columns: [],
          truncated: false,
          rows: found.map((object) => ({
            key: object.metadata.name,
            name: object.metadata.name,
            namespace: namespaced ? "shop" : null,
            cells: [],
            object,
          })),
        },
      }
    },
    readObject: async (_: string, { kind }: ResourceRef) => {
      calls.push({ kind: `one ${kind.kind}`, fields: [] })
      return { kind: "read", readAt: 1, object: { metadata: { labels: {} } } }
    },
    checkSecret: async (
      _: string,
      __: string,
      name: string,
      keys: readonly string[],
    ) => {
      checked.push(`${name}: ${keys.join(",")}`)
      if (checked.length > answered) await new Promise(() => {})
      return { kind: "read", readAt: 1, missing: missing[name] ?? [] }
    },
  } as unknown as ClusterApi
  const { result } = renderHook(() =>
    useRestartability(api, "c1", {
      scope,
      active: true,
      brief: (reason) => reason,
    }),
  )
  const run = async () => {
    act(() => result.current.run())
    await waitFor(() => expect(result.current.result).not.toBeNull())
  }
  return { result, calls, checked, run }
}

it("reads nothing until pressed, and for Secrets asks only for the name list and whether used keys exist", async () => {
  const { result, calls, checked, run } = setup(
    {
      Deployment: [
        deployment("web", secretEnv(["db", "user"], ["gone", "a"])),
        deployment("api", secretEnv(["db", "password"])),
      ],
      Secret: named("db"),
      ServiceAccount: named("default"),
    },
    "shop",
    { db: ["password"] },
  )
  await act(async () => {})
  expect(calls).toEqual([])
  await run()
  // The same Secret is checked only once, with its keys together.
  expect(checked).toEqual(["db: user,password"])
  expect(calls.find(({ kind }) => kind === "Secret")?.fields).toEqual([
    "metadata/name",
  ])
  expect(
    result.current.result?.failing.map(({ name, lines }) => [name, ...lines]),
  ).toEqual([
    ["web", "Secret gone was not found (env A)"],
    ["api", "Key password was not found in Secret db (env A)"],
  ])
  // Does not read unreferenced kinds, or Nodes when there is no nodeSelector.
  expect(calls.map(({ kind }) => kind)).not.toContain("PriorityClass")
  expect(calls.map(({ kind }) => kind)).not.toContain("Node")
  expect(calls.map(({ kind }) => kind)).toContain("one Namespace")
})

it("marks unreadable kinds as undecidable, and states unreadable workloads were not checked", async () => {
  const { result, run } = setup({
    Deployment: [
      deployment("web", {
        ...secretEnv(["db", "user"]),
        nodeSelector: { disk: "ssd" },
      }),
    ],
    StatefulSet: "forbidden",
    Secret: "forbidden",
    Node: "forbidden",
    ServiceAccount: named("default"),
  })
  await run()
  expect(result.current.result?.failing).toEqual([])
  expect(result.current.result?.unknown[0].lines).toEqual([
    "Secret db was not checked (env A): forbidden",
    "nodeSelector disk=ssd was not checked: forbidden",
  ])
  expect(result.current.result?.gaps).toEqual(["StatefulSets (forbidden)"])
  // The full text of refusal reasons is shown separately, once each.
  expect(result.current.result?.refusals).toEqual([
    "StatefulSet is forbidden",
    "Node is forbidden",
    "Secret is forbidden",
  ])
})

it("has a limit on the number of key checks, and marks the excess as undecidable", async () => {
  const names = Array.from({ length: KEY_CHECK_LIMIT + 1 }, (_, at) => `s${at}`)
  const { result, checked, run } = setup({
    Deployment: [
      deployment(
        "web",
        secretEnv(...names.map((name): [string, string] => [name, "a"])),
      ),
    ],
    Secret: named(...names),
    ServiceAccount: named("default"),
  })
  await run()
  expect(checked).toHaveLength(KEY_CHECK_LIMIT)
  expect(result.current.result?.unknown[0].lines).toEqual([
    `Secret s${KEY_CHECK_LIMIT} was not checked (env A): its keys were not checked, because at most ${KEY_CHECK_LIMIT} are read at once`,
  ])
})

it("reports being unable to read Namespace labels only once, not per workload", async () => {
  const objects = {
    Deployment: [deployment("web", {}), deployment("api", {})],
    ServiceAccount: named("default"),
    Namespace: "forbidden" as const,
  }
  const { result, run } = setup(objects, null)
  await run()
  expect(result.current.result?.unknown).toEqual([])
  expect(result.current.result?.unchecked).toEqual(["Pod Security (forbidden)"])
  expect(result.current.result?.refusals).toEqual(["Namespace is forbidden"])
})

it("returns counts while checking keys, and on cancel finishes without waiting for responses and does not send the rest", async () => {
  const names = Array.from({ length: 20 }, (_, at) => `s${at}`)
  const { result, checked } = setup(
    {
      Deployment: [
        deployment(
          "web",
          secretEnv(...names.map((name): [string, string] => [name, "a"])),
        ),
      ],
      Secret: named(...names),
      ServiceAccount: named("default"),
    },
    "shop",
    {},
    2,
  )
  act(() => result.current.run())
  await waitFor(() =>
    expect(result.current.progress).toEqual({ done: 2, total: 20 }),
  )
  const sent = checked.length
  await act(async () => result.current.stop())
  expect(result.current).toMatchObject({
    loading: false,
    stopped: true,
    result: null,
    progress: null,
  })
  expect(checked).toHaveLength(sent)
  expect(sent).toBeLessThan(20)
})
