import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useForbiddenWork } from "@/adapter/in/hooks/useForbiddenWork"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const message = (user: string) =>
  `pods is forbidden: User "${user}" cannot list resource "pods" in API group "" in the namespace "shop"`
const ACCOUNT = "system:serviceaccount:shop:web"

const OBJECTS: Record<string, unknown[]> = {
  Role: [
    {
      kind: "Role",
      metadata: { name: "reader", namespace: "shop" },
      rules: [{ apiGroups: [""], resources: ["pods"], verbs: ["get"] }],
    },
  ],
  RoleBinding: [
    {
      kind: "RoleBinding",
      metadata: { name: "web-reader", namespace: "shop" },
      roleRef: { kind: "Role", name: "reader" },
      subjects: [{ kind: "ServiceAccount", name: "web" }],
    },
  ],
}

async function open(text: string, extra: Partial<ClusterApi> = {}) {
  const api = {
    readObjects: vi.fn(async (_id: string, kind: ResourceKind) => ({
      kind: "read" as const,
      readAt: 1,
      table: {
        columns: [],
        truncated: false,
        rows: (OBJECTS[kind.kind] ?? []).map((object, at) => ({
          key: String(at),
          name: "",
          namespace: null,
          cells: [],
          object,
        })),
      },
    })),
    reviewAccess: vi.fn(async () => ({
      kind: "read" as const,
      readAt: 1,
      allowed: false,
      reason: "",
      evaluationError: "",
    })),
    ...extra,
  }
  const context = {
    api: api as unknown as ClusterApi,
    connectionId: "c1",
    active: true,
    brief: (reason: string) => reason,
    openRelated: () => null,
  }
  const opened = { text }
  const { result, rerender } = renderHook(
    (reconnects: number) =>
      useForbiddenWork(
        { ...context, reconnects },
        "https://dev.example.com",
        opened,
      ),
    { initialProps: 0 },
  )
  await act(async () => {})
  return { api, result, rerender }
}

it("shows, from the selected text, the near-miss Role bound to the subject, the fields that do not match, and the missing rules", async () => {
  const { api, result } = await open(message(ACCOUNT))
  expect(api.reviewAccess).toHaveBeenCalledExactlyOnceWith(
    "c1",
    { verb: "list", group: "", resource: "pods", namespace: "shop" },
    {
      user: ACCOUNT,
      groups: [
        "system:serviceaccounts:shop",
        "system:serviceaccounts",
        "system:authenticated",
      ],
    },
  )
  const { review: found, yaml } = result.current ?? {}
  expect(found?.decision.answer).toBe("denied")
  expect(
    found?.near.map(({ binding, mismatches }) => [binding.name, mismatches]),
  ).toEqual([["web-reader", ["verb"]]])
  expect(yaml).toContain("- list")
  expect(yaml).toContain("kind: ServiceAccount")
})

it("sends no request for text it cannot parse, and investigates when pasted again and clicked", async () => {
  const { api, result } = await open("connection refused")
  expect(result.current?.unreadable).toBe(true)
  act(() => result.current?.onTextChange(message(ACCOUNT)))
  await act(async () => {})
  expect(api.reviewAccess).not.toHaveBeenCalled()
  expect(api.readObjects).not.toHaveBeenCalled()
  act(() => result.current?.onExplain())
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledOnce()
  expect(result.current?.unreadable).toBe(false)
})

it("does not say it cannot parse when opened with nothing selected", async () => {
  const { result } = await open("")
  expect(result.current?.unreadable).toBe(false)
  expect(result.current?.parsed).toBeNull()
})

it("reports it as undeterminable for a User that is not allowed and when asking is not permitted", async () => {
  const user = await open(message("alice"))
  expect(user.result.current?.review?.decision).toEqual({
    answer: "unknown",
    reason: "Groups of this user are not known, and a group may allow it.",
  })
  const refused = await open(message(ACCOUNT), {
    reviewAccess: async () => ({
      kind: "refused",
      code: 403,
      error: "subjectaccessreviews is forbidden",
      retryable: false,
    }),
  })
  expect(refused.result.current?.review?.decision).toEqual({
    answer: "unknown",
    reason: "subjectaccessreviews is forbidden",
  })
})

it("shows no rule to add when it is now allowed", async () => {
  const { result } = await open(message(ACCOUNT), {
    reviewAccess: async () => ({
      kind: "read",
      readAt: 1,
      allowed: true,
      reason: "RBAC",
      evaluationError: "",
    }),
  })
  expect(result.current?.review?.decision.answer).toBe("allowed")
  expect(result.current?.yaml).toBeNull()
})

it("investigates the same text again after reconnecting", async () => {
  const { api, rerender } = await open(message(ACCOUNT))
  rerender(1)
  await act(async () => {})
  expect(api.reviewAccess).toHaveBeenCalledTimes(2)
})
