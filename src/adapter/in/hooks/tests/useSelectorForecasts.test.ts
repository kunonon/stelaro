import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { ForecastContext } from "@/adapter/in/hooks/useManifestForecasts"
import { useSelectorForecasts } from "@/adapter/in/hooks/useSelectorForecasts"
import type { ResourceKind } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const PDB: ResourceKind = {
  group: "policy",
  version: "v1",
  plural: "poddisruptionbudgets",
  kind: "PodDisruptionBudget",
  namespaced: true,
  label: "PodDisruptionBudget",
}
const deployment = (labels: object) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", uid: "d1" },
  spec: { template: { metadata: { labels }, spec: {} } },
})
const table = (...rows: unknown[]) => ({
  kind: "read",
  readAt: 1,
  table: {
    columns: [],
    truncated: false,
    rows: rows.map((object) => ({ object })),
  },
})
const WEB = { metadata: { name: "web" }, spec: { selector: { app: "web" } } }

function setup(answers: Record<string, unknown> = {}) {
  const readObjects = vi.fn(async (_id: string, kind: ResourceKind) =>
    kind.kind in answers
      ? answers[kind.kind]
      : table(...(kind.kind === "Service" ? [WEB] : [])),
  )
  const before = deployment({ app: "web" })
  const context = (app: string, rest: object = {}) =>
    ({
      api: { readObjects },
      connectionId: "c1",
      target: { namespace: "shop", name: "web" },
      kinds: [PDB],
      kindList: { unread: false, error: "", failed: [] },
      object: before,
      // While editing it is the YAML tab, so the overview is not shown.
      live: false,
      yamlLive: true,
      reconnects: 0,
      created: [],
      refusals: new Map(),
      brief: (reason: string) => reason,
      change:
        app === "web"
          ? "unchanged"
          : {
              before,
              edited: deployment({ app }),
              after: deployment({ app }),
              checked: false,
            },
      ...rest,
    }) as unknown as ForecastContext
  const hook = renderHook(
    (props: ForecastContext) => useSelectorForecasts(props),
    { initialProps: context("web") },
  )
  const kinds = () => readObjects.mock.calls.map(([, kind]) => kind.kind)
  return { readObjects, context, kinds, ...hook }
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

it("on the YAML tab, reads only when labels change, and reads Pods once only when some Service would deselect them", async () => {
  const { context, kinds, readObjects, result, rerender } = setup()
  await settle()
  expect(readObjects).not.toHaveBeenCalled()
  expect(result.current).toBeNull()

  rerender(context("next"))
  expect(result.current).toMatchObject([
    { tone: "note", text: "Selector impact: checking what is selected…" },
  ])
  await settle()
  expect(kinds()).toEqual([
    "Service",
    "PodDisruptionBudget",
    "NetworkPolicy",
    "Pod",
  ])
  // Fields needed to match ports referred to by name.
  expect(readObjects.mock.calls[2]).toEqual([
    "c1",
    expect.anything(),
    {
      namespace: "shop",
      fields: expect.arrayContaining(["spec/ingress"]),
    },
  ])
  expect(result.current?.[0]).toMatchObject({
    tone: "warning",
    text: "Selector impact: Service web stops selecting these pods",
  })

  await settle(60_000)
  expect(kinds().filter((kind) => kind === "Pod")).toHaveLength(1)
  expect(kinds()).toHaveLength(7)
  // Does not read while moved to another tab.
  rerender(context("next", { yamlLive: false }))
  await settle(120_000)
  expect(kinds()).toHaveLength(7)
})

it("writes that unreadable kinds cannot be verified, and shows what could be read", async () => {
  const { context, result, rerender } = setup({
    NetworkPolicy: {
      kind: "refused",
      code: 403,
      error: "forbidden",
      retryable: false,
    },
    Pod: {
      kind: "refused",
      code: 403,
      error: "no pods",
      retryable: false,
    },
  })
  rerender(context("next"))
  await settle()
  expect(result.current).toMatchObject([
    {
      tone: "effect",
      details: [
        "Takes effect as pods are replaced.",
        "web: can't check whether other pods still match (no pods).",
      ],
    },
    {
      text: "Selector impact: not everything could be checked",
      details: [
        "Can't check NetworkPolicies: forbidden",
        "Can't check Pods: no pods",
      ],
    },
    { tone: "note" },
  ])
})

it("does not claim PodDisruptionBudgets were checked while waiting for the list of kinds", async () => {
  const { context, result, rerender } = setup()
  const waiting = {
    kinds: [],
    kindList: { unread: true, error: "", failed: [] },
  }
  rerender(context("next", waiting))
  await settle()
  expect(result.current).toMatchObject([
    { text: "Selector impact: checking what is selected…" },
  ])
  rerender(context("next"))
  await settle()
  expect(result.current?.[0].text).toBe(
    "Selector impact: Service web stops selecting these pods",
  )
})
