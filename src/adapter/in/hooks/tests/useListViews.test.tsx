import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  type ListViewContext,
  useListViews,
} from "@/adapter/in/hooks/useListViews"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const CONFIG_MAP: ResourceKind = {
  ...POD_KIND,
  kind: "ConfigMap",
  plural: "configmaps",
  label: "ConfigMaps",
}
const contextOf = (kind: ResourceKind, namespace: string | null = null) => ({
  api: {} as ClusterApi,
  connectionId: "c1",
  kind,
  kinds: [],
  kindList: { unread: false, error: "", failed: [] },
  table: null,
  namespace,
  filter: (table: ResourceTable) => table,
  scope: namespace === null ? [] : [namespace],
  live: true,
  reconnects: 0,
  openDetail: () => {},
  brief: (reason: string) => reason,
})

it("leaves the options empty for a kind with no registered views", () => {
  const { result } = renderHook(() =>
    useListViews(contextOf({ ...CONFIG_MAP, group: "example.com" })),
  )
  expect(result.current.choice.options).toEqual([])
  expect(result.current.choice.value).toBe("list")
})

const refresh = vi.fn()
const shown: Record<string, boolean> = {}
// By cause for Pod, and for ConfigMap an Unused check that is selectable only while narrowed to a
// namespace.
const useViews = ({ kind, namespace, isShown }: ListViewContext) => {
  shown.cause = isShown("cause")
  return {
    cause: kind.kind === "Pod" ? { label: "By cause", refresh } : null,
    single:
      kind.kind === "ConfigMap"
        ? {
            label: "Unused check",
            disabled: namespace === null ? "Narrow to one namespace" : null,
          }
        : null,
  }
}

it("remembers the selected view per kind, and returns to the table while it cannot be selected", () => {
  const { result, rerender } = renderHook(
    (context: ReturnType<typeof contextOf>) => useListViews(context, useViews),
    { initialProps: contextOf(POD_KIND) },
  )
  expect(result.current.choice.options.map(({ label }) => label)).toEqual([
    "List",
    "By cause",
  ])
  expect(shown.cause).toBe(false)
  result.current.refresh()
  expect(refresh).not.toHaveBeenCalled()

  act(() => result.current.choice.onChange("cause"))
  expect(result.current.choice.value).toBe("cause")
  expect(shown.cause).toBe(true)
  result.current.refresh()
  expect(refresh).toHaveBeenCalledTimes(1)

  rerender(contextOf(CONFIG_MAP, "team-a"))
  expect(result.current.choice.value).toBe("list")
  act(() => result.current.choice.onChange("single"))
  expect(result.current.choice.value).toBe("single")
  rerender(contextOf(CONFIG_MAP))
  expect(result.current.choice.value).toBe("list")

  rerender(contextOf(POD_KIND))
  expect(result.current.choice.value).toBe("cause")
})
