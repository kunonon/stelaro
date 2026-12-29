import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useFieldExamples } from "@/adapter/in/hooks/useFieldExamples"
import type { FieldExamples } from "@/domain/field-examples"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const kindOf = (kind: string, plural: string): ResourceKind => ({
  group: "",
  version: "v1",
  kind,
  plural,
  label: plural,
  namespaced: true,
})
const NONE: FieldExamples = {
  values: [],
  more: 0,
  withheld: 0,
  long: 0,
  read: 1,
  truncated: false,
  incomplete: null,
  namespace: null,
}
const TEXT = "spec:\n  containers:\n    - image: nginx\n"

function rendered(
  fieldExamples: ClusterApi["fieldExamples"],
  kind: ResourceKind | null = kindOf("Pod", "pods"),
) {
  const api = { fieldExamples: vi.fn(fieldExamples) }
  const hook = renderHook(
    ({ reconnects }) =>
      useFieldExamples(api, "c", {
        kind,
        namespace: "shop",
        text: TEXT,
        reconnects,
      }),
    { initialProps: { reconnects: 0 } },
  )
  return {
    api,
    result: hook.result,
    reconnect: (reconnects: number) => hook.rerender({ reconnects }),
  }
}

it("asks about the field under the cursor with list positions as *", async () => {
  const { api, result } = rendered(async () => ({
    kind: "read",
    readAt: 0,
    ...NONE,
  }))
  await act(async () => result.current.onOpen(3, 10))
  expect(api.fieldExamples).toHaveBeenCalledWith(
    "c",
    kindOf("Pod", "pods"),
    "shop",
    ["spec", "containers", "*", "image"],
  )
  expect(result.current.view).toMatchObject({
    label: "spec.containers[0].image",
    error: "",
    examples: { read: 1 },
  })
  expect(
    result.current.place({ key: null, value: "redis", count: 1, names: [] }),
  ).toEqual({
    range: { startLine: 3, startColumn: 14, endLine: 3, endColumn: 19 },
    text: "redis",
  })
})

it("does not ask for unresolvable places or Secrets", async () => {
  const pod = rendered(async () => {
    throw "should not ask"
  })
  await act(async () => pod.result.current.onOpen(1, 2))
  expect(pod.api.fieldExamples).not.toHaveBeenCalled()
  expect(pod.result.current.view?.error).toContain("only for single values")

  const secret = rendered(
    async () => {
      throw "should not ask"
    },
    kindOf("Secret", "secrets"),
  )
  await act(async () => secret.result.current.onOpen(3, 10))
  expect(secret.api.fieldExamples).not.toHaveBeenCalled()
  expect(secret.result.current).toMatchObject({
    disabled: "Values of Secrets are not listed",
    view: null,
  })
  expect(
    rendered(async () => ({ kind: "read", readAt: 0, ...NONE }), null).result
      .current.disabled,
  ).not.toBeNull()
})

it("shows the rejection reason and discards responses arriving after close", async () => {
  const { result } = rendered(async () => ({
    kind: "refused",
    code: 403,
    error: "pods is forbidden",
    retryable: false,
  }))
  await act(async () => result.current.onOpen(3, 10))
  expect(result.current.view?.error).toBe("Pods is forbidden")

  let answer: () => void = () => {}
  const late = rendered(
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ kind: "read", readAt: 0, ...NONE })
      }),
  )
  act(() => late.result.current.onOpen(3, 10))
  act(() => late.result.current.view?.onClose())
  await act(async () => answer())
  expect(late.result.current.view).toBeNull()
})

it("on reconnect, re-reads only what could not be read", async () => {
  const refused = {
    kind: "refused",
    code: 401,
    error: "expired",
    retryable: false,
  } as const
  const partial = {
    kind: "read",
    readAt: 0,
    ...NONE,
    incomplete: "cut",
  } as const
  const answers = [refused, partial, refused, { ...partial, incomplete: null }]
  const { api, result, reconnect } = rendered(
    async () => answers.shift() ?? refused,
  )
  // Not read unless open
  await act(async () => reconnect(1))
  expect(api.fieldExamples).not.toHaveBeenCalled()
  await act(async () => result.current.onOpen(3, 10))
  expect(result.current.view?.error).toBe("Expired")
  await act(async () => reconnect(2))
  expect(result.current.view).toMatchObject({
    error: "",
    examples: { incomplete: "cut" },
  })
  // Even if re-reading fails, keep what was read
  await act(async () => reconnect(3))
  expect(result.current.view).toMatchObject({
    error: "Expired",
    examples: { incomplete: "cut" },
  })
  await act(async () => reconnect(4))
  expect(result.current.view).toMatchObject({
    error: "",
    examples: { incomplete: null },
  })
  await act(async () => reconnect(5))
  expect(api.fieldExamples).toHaveBeenCalledTimes(4)
})
