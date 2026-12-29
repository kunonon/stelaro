import { expect, it } from "vitest"
import { type ChangeOutcome, outcomeLine } from "@/domain/change"
import {
  EVICTION_BUDGET_FIELDS,
  evictionCheck,
  evictionOutcome,
  isBudgetRefusal,
} from "@/domain/eviction"
import type { Listed } from "@/domain/read-note"

type Fields = Record<string, unknown>
const pod = ({
  phase = "Running",
  ready = "True",
  labels = { app: "web" } as Fields | undefined,
  deletionTimestamp = undefined as string | undefined,
} = {}) => ({
  metadata: { name: "web-1", namespace: "shop", labels, deletionTimestamp },
  status: { phase, conditions: [{ type: "Ready", status: ready }] },
})
const budget = (
  name: string,
  status: Fields = {},
  {
    namespace = "shop" as string | null,
    selector = { matchLabels: { app: "web" } } as unknown,
    spec = {} as Fields,
    generation = 1,
  } = {},
) => ({
  metadata: { name, namespace, generation },
  spec: { selector, ...spec },
  status: {
    disruptionsAllowed: 0,
    currentHealthy: 2,
    desiredHealthy: 2,
    observedGeneration: 1,
    ...status,
  },
})
const all = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})

it("is blocked while there are no allowed disruptions, with the name and healthy count in the reason", () => {
  expect(evictionCheck(pod(), all(budget("web")))).toEqual({
    state: "blocked",
    budget: { namespace: "shop", name: "web", allowed: 0 },
    reason:
      "PodDisruptionBudget web allows 0 disruptions now (needs 2 healthy pods, has 2)",
  })
  expect(
    evictionCheck(pod(), all(budget("web", { disruptionsAllowed: 1 }))),
  ).toMatchObject({ state: "open", budget: { name: "web", allowed: 1 } })
})

it("does not count PodDisruptionBudgets in other namespaces or selectors that do not match, and an empty selector matches the whole namespace", () => {
  const open = { state: "open", budget: null }
  expect(
    evictionCheck(pod(), all(budget("web", {}, { namespace: "other" }))),
  ).toMatchObject(open)
  expect(
    evictionCheck(
      pod(),
      all(budget("web", {}, { selector: { matchLabels: { app: "db" } } })),
    ),
  ).toMatchObject(open)
  expect(
    evictionCheck(pod(), all(budget("web", {}, { selector: null }))),
  ).toMatchObject(open)
  expect(
    evictionCheck(
      pod({ labels: undefined }),
      all(budget("every", {}, { selector: {} })),
    ),
  ).toMatchObject({ state: "blocked" })
})

it("includes the namespace and healthy count needed for the decision in the fields to read, and does not say allowed when unreadable", () => {
  expect(EVICTION_BUDGET_FIELDS).toEqual(
    expect.arrayContaining([
      "metadata/namespace",
      "metadata/generation",
      "spec",
      "status/disruptionsAllowed",
      "status/observedGeneration",
      "status/currentHealthy",
      "status/desiredHealthy",
    ]),
  )
  expect(
    evictionCheck(pod(), all(budget("web", {}, { namespace: null }))),
  ).toMatchObject({ state: "unknown" })
  expect(
    evictionCheck(
      pod({ ready: "False" }),
      all(budget("web", { currentHealthy: undefined })),
    ),
  ).toMatchObject({ state: "unknown" })
})

it("can evict finished, Pending and terminating Pods however many PodDisruptionBudgets match, even if unreadable", () => {
  const unread: Listed = { items: null, error: "forbidden", truncated: false }
  for (const exempt of [
    pod({ phase: "Succeeded" }),
    pod({ phase: "Failed" }),
    pod({ phase: "Pending", ready: "False" }),
    pod({ deletionTimestamp: "2026-12-23T00:00:00Z" }),
  ])
    for (const budgets of [all(budget("a"), budget("b")), unread])
      expect(evictionCheck(exempt, budgets)).toEqual({
        state: "open",
        budget: null,
        note: "",
      })
  expect(evictionCheck(pod(), unread)).toEqual({
    state: "unknown",
    reason: "Could not read PodDisruptionBudgets: forbidden",
  })
})

it("is rejected when two or more match, even with allowed disruptions", () => {
  const roomy = { disruptionsAllowed: 5 }
  expect(
    evictionCheck(pod(), all(budget("a", roomy), budget("b", roomy))),
  ).toEqual({
    state: "refused",
    names: ["a", "b"],
    reason:
      "2 PodDisruptionBudgets cover this pod (a, b), so the API server refuses to evict it",
  })
})

it("allows a Pod that is not Ready when the budget is satisfied, or under AlwaysAllow", () => {
  const sick = pod({ ready: "False" })
  expect(evictionCheck(sick, all(budget("web")))).toMatchObject({
    state: "open",
    budget: null,
  })
  const short = { currentHealthy: 1 }
  expect(evictionCheck(sick, all(budget("web", short)))).toMatchObject({
    state: "blocked",
  })
  expect(
    evictionCheck(
      sick,
      all(
        budget("web", short, {
          spec: { unhealthyPodEvictionPolicy: "AlwaysAllow" },
        }),
      ),
    ),
  ).toMatchObject({ state: "open" })
  // A PodDisruptionBudget written as needing none is not counted as satisfied.
  expect(
    evictionCheck(
      sick,
      all(budget("web", { currentHealthy: 0, desiredHealthy: 0 })),
    ),
  ).toMatchObject({ state: "blocked" })
})

it("does not use a stale allowed count right after a change, and does not say allowed from a cut-off list", () => {
  expect(
    evictionCheck(
      pod(),
      all(budget("web", { disruptionsAllowed: 3 }, { generation: 2 })),
    ),
  ).toMatchObject({
    state: "blocked",
    reason:
      "PodDisruptionBudget web has not reported how many disruptions it allows yet",
  })
  const cut = (...items: unknown[]): Listed => ({
    ...all(...items),
    truncated: true,
  })
  expect(evictionCheck(pod(), cut())).toMatchObject({ state: "unknown" })
  expect(
    evictionCheck(pod(), cut(budget("web", { disruptionsAllowed: 1 }))),
  ).toMatchObject({ state: "unknown" })
  // If even one does not allow it, the result is decided without reading the rest.
  expect(evictionCheck(pod(), cut(budget("web")))).toMatchObject({
    state: "blocked",
  })
})

const rejected = (
  code: number,
  error: string,
  causes: { reason?: string; field: string; message: string }[] = [],
): ChangeOutcome => ({
  kind: "rejected",
  code,
  error,
  conflict: false,
  replaced: false,
  changed: false,
  causes,
})

it("adds the sentence of the rejecting PodDisruptionBudget to the reason, distinct from a rate-limit 429", () => {
  const refused = rejected(429, "Cannot evict pod.", [
    {
      reason: "DisruptionBudget",
      field: "",
      message: "The disruption budget web needs 2 healthy pods",
    },
  ])
  expect(isBudgetRefusal(refused)).toBe(true)
  expect(isBudgetRefusal(rejected(429, "too many requests"))).toBe(false)
  expect(outcomeLine(evictionOutcome(refused), "Evicted")).toEqual({
    tone: "failed",
    text: "The cluster rejected the change",
    detail: "Cannot evict pod. The disruption budget web needs 2 healthy pods",
  })
})

it("says nothing changed only for the 500 caused by multiple PodDisruptionBudgets", () => {
  const several = rejected(
    500,
    "This pod has more than one PodDisruptionBudget, which the eviction subresource does not support.",
  )
  expect(outcomeLine(evictionOutcome(several), "").text).toBe(
    "The cluster rejected the change",
  )
  expect(
    outcomeLine(evictionOutcome(rejected(500, "etcdserver: timed out")), "")
      .text,
  ).toBe("Could not confirm the result of the change")
})
