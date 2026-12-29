import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useMyAccess } from "@/adapter/in/hooks/useMyAccess"
import type { AccessQuestion, OwnRules } from "@/domain/access"
import { NODE_KIND, POD_KIND, SERVICE_KIND } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const KINDS = [POD_KIND, SERVICE_KIND, NODE_KIND]
const rule = (verbs: string[], resources: string[]) => ({
  verbs,
  apiGroups: [""],
  resources,
  resourceNames: [],
})
const read = <T>(value: T) => ({ kind: "read" as const, readAt: 1, ...value })

async function open(
  ownRules: (
    id: string,
    namespace: string | null,
  ) => Promise<ReadOutcome<OwnRules>>,
  allowed: (question: AccessQuestion) => boolean = () => true,
) {
  const api = {
    ownRules: vi.fn(ownRules),
    reviewAccess: vi.fn(async (_id: string, question: AccessQuestion) =>
      read({ allowed: allowed(question), reason: "", evaluationError: "" }),
    ),
  }
  const { result } = renderHook(() =>
    useMyAccess(api, "c1", {
      kinds: KINDS,
      version: null,
      initialNamespace: "shop",
      active: true,
      reconnects: 0,
    }),
  )
  await act(async () => {})
  return { api, result }
}

it("derives access to kinds and Pod operations from the namespace rules, and reads cluster-wide kinds when the section is opened", async () => {
  // Rules for nodes allowed by a RoleBinding do not apply to cluster-wide kinds.
  const { api, result } = await open(async (_, namespace) =>
    read({
      incomplete: false,
      rules:
        namespace === null
          ? []
          : [
              rule(["get", "list"], ["pods", "nodes"]),
              rule(["get"], ["pods/log", "pods/exec"]),
              rule(["get", "create"], ["pods/portforward"]),
            ],
    }),
  )
  expect(
    result.current.rows.map(({ label, answers }) => [label, answers]),
  ).toEqual([
    [
      "Pods",
      { list: "allowed", create: "denied", update: "denied", delete: "denied" },
    ],
    [
      "Services",
      { list: "denied", create: "denied", update: "denied", delete: "denied" },
    ],
  ])
  expect(result.current.pods.map(({ id, answer }) => [id, answer])).toEqual([
    ["logs", "allowed"],
    // No create. Some clusters allow use, so it does not say it cannot.
    ["shell", "unknown"],
    ["attach", "denied"],
    ["portForward", "allowed"],
    ["debug", "denied"],
    ["debugCopy", "denied"],
  ])
  expect(api.ownRules.mock.calls).toEqual([["c1", "shop"]])
  expect(api.reviewAccess).not.toHaveBeenCalled()

  act(() => result.current.cluster.setOpen(true))
  await act(async () => {})
  expect(api.ownRules.mock.calls[1]).toEqual(["c1", null])
  expect(result.current.cluster.rows[0].answers.list).toBe("denied")
})

it("automatically asks only about Pod operations when the answer is incomplete, and asks the rest when Check is clicked", async () => {
  const { api, result } = await open(
    async () => read({ incomplete: true, rules: [] }),
    ({ verb }) => verb !== "delete",
  )
  const asked = api.reviewAccess.mock.calls.length
  expect(
    // A Debug copy creates a Pod itself.
    api.reviewAccess.mock.calls.every(
      ([, { verb, subresource }]) => subresource || verb === "create",
    ),
  ).toBe(true)
  expect(result.current.pods.every(({ answer }) => answer === "allowed")).toBe(
    true,
  )
  const [pods] = result.current.rows
  expect(pods.answers.delete).toBe("unknown")
  act(() => result.current.inside.check(pods.undecided))
  expect(result.current.rows[0].asking).toBe(true)
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledTimes(asked + 4)
  expect(result.current.rows[0].answers).toEqual({
    list: "allowed",
    create: "allowed",
    update: "allowed",
    delete: "denied",
  })
})

it("shows the reason when rules cannot be read and allows asking one at a time; does not show previous answers after changing namespace", async () => {
  const { result } = await open(
    async (_, namespace) =>
      namespace === "shop"
        ? { kind: "refused", code: 403, error: "no", retryable: false }
        : read({ incomplete: false, rules: [rule(["list"], ["pods"])] }),
    () => false,
  )
  expect(result.current.inside.error).toBe("no")
  expect(result.current.rows[0].answers.list).toBe("unknown")
  act(() => result.current.inside.check(result.current.rows[0].undecided))
  await act(async () => {})
  expect(result.current.rows[0].answers.list).toBe("denied")
  act(() => result.current.setNamespace("ops"))
  await act(async () => {})
  expect(result.current.inside.error).toBe("")
  expect(result.current.rows[0].answers.list).toBe("allowed")
})

it("asks about Pod operations again only once on Refresh even while the rules keep being refused", async () => {
  let granted = false
  const { api, result } = await open(
    async () => ({
      kind: "refused",
      code: 403,
      error: "no",
      retryable: false,
    }),
    () => granted,
  )
  const asked = api.reviewAccess.mock.calls.length
  expect(result.current.pods.map(({ answer }) => answer)).not.toContain(
    "allowed",
  )
  granted = true
  act(() => result.current.refresh())
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledTimes(asked * 2)
  expect(result.current.pods.every(({ answer }) => answer === "allowed")).toBe(
    true,
  )
})

it("counts Pod operations as being asked, not undeterminable, while asking", async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const reviewAccess = vi.fn(async () => {
    await held
    return read({ allowed: true, reason: "", evaluationError: "" })
  })
  const { result } = renderHook(() =>
    useMyAccess(
      {
        ownRules: async () => read({ incomplete: true, rules: [] }),
        reviewAccess,
      },
      "c1",
      {
        kinds: KINDS,
        version: null,
        initialNamespace: "shop",
        active: true,
        reconnects: 0,
      },
    ),
  )
  await act(async () => {})
  expect(reviewAccess).toHaveBeenCalled()
  expect(result.current.pods.every(({ asking }) => asking)).toBe(true)
  await act(async () => release())
  await act(async () => {})
  expect(
    result.current.pods.map(({ answer, asking }) => [answer, asking]),
  ).toEqual(result.current.pods.map(() => ["allowed", false]))
})
