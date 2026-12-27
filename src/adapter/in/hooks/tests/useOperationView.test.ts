import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  rememberOrigins,
  useOperationView,
} from "@/adapter/in/hooks/useOperationView"
import type { Operation } from "@/domain/operation"

afterEach(cleanup)

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  connectionId: "c1",
  purpose: null,
  request: null,
  batch: null,
  action: "GET",
  target: "https://k3s:6443/api/v1/pods",
  startedAt: 0,
  durationMs: 5,
  status: 200,
  auditId: null,
  answeredAt: null,
  bytes: 0,
  error: null,
  cancelled: false,
  unsent: false,
  expected: null,
  warnings: [],
  stream: false,
  ...extra,
})

const NONE = new Map()

it("show clears the filter if it hides the record, and expands the batch first for a request inside one", () => {
  const operations = [
    operation(1),
    operation(2, {
      action: "DELETE",
      purpose: "delete",
      batch: { id: "b1", label: "Delete pods", index: 1 },
    }),
  ]
  const { result } = renderHook(() => useOperationView(operations, NONE))
  act(() => result.current.setFilter("failed"))
  expect(result.current.rows).toEqual([])
  act(() => result.current.show(2))
  expect(result.current.filter).toBe("all")
  expect(result.current.rows.map(({ key }) => key)).toContain("2")
  expect(result.current.reveal).toEqual({ key: "2" })

  // If not hidden, the filter does not change.
  act(() => result.current.setFilter("changes"))
  act(() => result.current.show(2))
  expect(result.current.filter).toBe("changes")
  // A record that no longer remains changes nothing.
  const { reveal } = result.current
  act(() => result.current.show(99))
  expect(result.current.reveal).toBe(reveal)
})

it("keeps the selected cluster in the options even after its records are pushed out, and tells clusters apart by title", () => {
  const origins = rememberOrigins(NONE, [
    {
      connectionId: "c1",
      title: "dev (host-a)",
      context: "dev",
      target: {
        source: { kind: "text" },
        context: "dev",
        awsProfile: null,
        fingerprint: null,
      },
    },
  ])
  let operations = [operation(1), operation(2, { connectionId: "c2" })]
  const { result, rerender } = renderHook(() =>
    useOperationView(operations, origins),
  )
  expect(result.current.clusters.map(({ title }) => title)).toEqual([
    "dev (host-a)",
    "dev",
  ])
  act(() => result.current.setCluster(result.current.clusters[0].value))
  expect(result.current.rows).toHaveLength(1)
  operations = [operations[1]]
  rerender()
  expect(result.current.rows).toEqual([])
  expect(result.current.clusters).toHaveLength(2)
  expect(result.current.markdown(String)).toContain("| Time |")
})

it("keeps the origins of closed tabs' connections, and returns the same value if nothing changed", () => {
  const tab = {
    connectionId: "c1",
    title: "dev",
    context: "dev",
    target: {
      source: { kind: "default" as const },
      context: "dev",
      awsProfile: null,
      fingerprint: null,
    },
  }
  const known = rememberOrigins(NONE, [tab])
  expect(rememberOrigins(known, [])).toBe(known)
  expect(rememberOrigins(known, [tab])).toBe(known)
  expect(
    rememberOrigins(known, [{ ...tab, title: "dev #2" }]).get("c1")?.title,
  ).toBe("dev #2")
})
