import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { accessMemory } from "@/adapter/in/hooks/access-memory"
import {
  EXEC_NEED,
  SAVE_NEED,
  useDetailAccess,
} from "@/adapter/in/hooks/useDetailAccess"
import type {
  DetailContext,
  DetailTab,
} from "@/adapter/in/hooks/useDetailSections"
import type { AccessQuestion, OwnRules } from "@/domain/access"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const DELETE = { verb: "delete" }
const read = <T>(value: T) => ({
  kind: "read" as const,
  readAt: Date.now(),
  ...value,
})
const rules = (
  verbs: string[],
  incomplete = false,
  resources = ["pods"],
): OwnRules => ({
  rules: [{ verbs, apiGroups: [""], resources, resourceNames: [] }],
  incomplete,
})

function setup(
  own: () => Promise<ReadOutcome<OwnRules>>,
  allowed: (question: AccessQuestion) => boolean = () => false,
) {
  const api = {
    ownRules: vi.fn(own),
    reviewAccess: vi.fn(async (_id: string, question: AccessQuestion) =>
      read({ allowed: allowed(question), reason: "", evaluationError: "" }),
    ),
  }
  const memory = accessMemory()
  const refusals = new Map<string, string>()
  const open = (
    name = "web",
    { tab = "overview" as DetailTab, reconnects = 0, minor = "37" } = {},
  ) =>
    renderHook(
      (props: { tab: DetailTab; reconnects: number }) =>
        useDetailAccess(
          {
            api: api as unknown as ClusterApi,
            connectionId: "c1",
            target: { kind: POD_KIND, namespace: "shop", name },
            visible: true,
            refusals,
            ...props,
          } as DetailContext,
          {
            memory,
            version: { gitVersion: "", major: "1", minor },
            needs: [DELETE, DELETE],
          },
        ),
      { initialProps: { tab, reconnects } },
    )
  return { api, open }
}
const settle = () => act(async () => {})

it("pressable before the answer arrives, and returns a reason once known to be missing", async () => {
  const { open } = setup(async () => read(rules(["get", "update"])))
  const { result } = open()
  expect(result.current.denied(DELETE)).toBeNull()
  await settle()
  expect(result.current.denied(DELETE)).toBe(
    "You are not allowed to delete pods in namespace shop. If your access changed, press Refresh.",
  )
  expect(result.current.denied(SAVE_NEED)).toBeNull()
})

it("pressable when it could not be read", async () => {
  const { api, open } = setup(async () => ({
    kind: "refused",
    code: 403,
    error: "no",
    retryable: false,
  }))
  const { result } = open()
  await settle()
  expect(result.current.denied(DELETE)).toBeNull()
  expect(api.reviewAccess).not.toHaveBeenCalled()
})

it("does not ask again for another resource opened next; asks again after Refresh, reconnect or 1 minute", async () => {
  vi.useFakeTimers()
  let verbs = ["get"]
  const { api, open } = setup(async () => read(rules(verbs)))
  open("web")
  await settle()
  const { result, rerender } = open("db")
  await settle()
  expect(api.ownRules).toHaveBeenCalledTimes(1)
  expect(result.current.denied(DELETE)).not.toBeNull()

  verbs = ["get", "delete"]
  act(() => result.current.refresh())
  await settle()
  expect(api.ownRules).toHaveBeenCalledTimes(2)
  expect(result.current.denied(DELETE)).toBeNull()

  rerender({ tab: "overview", reconnects: 1 })
  await settle()
  expect(api.ownRules).toHaveBeenCalledTimes(3)

  vi.advanceTimersByTime(60_001)
  open("cache", { reconnects: 1 })
  await settle()
  expect(api.ownRules).toHaveBeenCalledTimes(4)
})

it("when rule answers are incomplete, asks one by one only about visible operations and the tab's", async () => {
  const { api, open } = setup(
    async () => read(rules(["get"], true)),
    ({ verb, name }) =>
      verb === "update" || (verb === "delete" && name === "db"),
  )
  const asked = () =>
    api.reviewAccess.mock.calls.map(([, question]) => question)
  const { result, rerender } = open("web")
  await settle()
  // Asks without a name, and if rejected asks with the name
  expect(asked().map(({ verb, name }) => [verb, name])).toEqual([
    ["delete", undefined],
    ["delete", "web"],
  ])
  expect(result.current.denied(DELETE)).not.toBeNull()
  // Operations of a tab not yet opened are not decided
  expect(result.current.denied(EXEC_NEED)).toBeNull()

  rerender({ tab: "yaml", reconnects: 0 })
  await settle()
  expect(
    asked()
      .slice(2)
      .map(({ verb }) => verb),
  ).toEqual(["update"])
  expect(result.current.denied(SAVE_NEED)).toBeNull()

  // A resource allowed for specific names can be pressed. Answers without a name are reused.
  const other = open("db")
  await settle()
  expect(
    asked()
      .slice(3)
      .map(({ verb, name }) => [verb, name]),
  ).toEqual([["delete", "db"]])
  expect(other.result.current.denied(DELETE)).toBeNull()
})

it("when get exists but not create, stays pressable with a caution; not needed up to 1.34", async () => {
  const own = async () => read(rules(["get"], false, ["pods/exec"]))
  const { open } = setup(own)
  const { result } = open()
  await settle()
  expect(result.current.denied(EXEC_NEED)).toBeNull()
  expect(result.current.createNote(EXEC_NEED)).toBe(
    "You can get pods/exec but not create it. Kubernetes 1.35 and later may also need create.",
  )
  const old = setup(own).open("web", { minor: "34" })
  await settle()
  expect(old.result.current.createNote(EXEC_NEED)).toBe("")
})
