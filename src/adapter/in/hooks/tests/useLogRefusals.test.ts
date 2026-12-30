import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useLogEvents } from "@/adapter/in/hooks/useLogEvents"
import { useLogWorkloads } from "@/adapter/in/hooks/useLogWorkloads"
import type { LogSource, LogWorkload } from "@/domain/log-sources"

afterEach(cleanup)

const HELD = "forbidden. Not retried automatically. Use Refresh to try again."

function setup() {
  const readObjects = vi.fn(async () => ({
    kind: "refused" as const,
    code: 403,
    error: "forbidden",
    retryable: false,
  }))
  const context = {
    api: { readObjects },
    connectionId: "c1",
    reconnects: 0,
    refusals: new Map<string, string>(),
    brief: (reason: string) => reason,
  } as unknown as DetailContext
  return { readObjects, context }
}

it("writes, in the shared wording, that events not read due to a remembered 403 are not being resent, and sends them on Refresh", async () => {
  const { readObjects, context } = setup()
  const open = () =>
    renderHook(() =>
      useLogEvents(context, {
        on: true,
        active: true,
        sources: [{ namespace: "shop", uid: "p1" } as LogSource],
        windowOf: () => null,
        from: null,
      }),
    )
  const first = open()
  await waitFor(() =>
    expect(first.result.current.error).toBe(
      "Could not read the pod events: forbidden",
    ),
  )
  first.unmount()
  const again = open()
  await waitFor(() =>
    expect(again.result.current.error).toBe(
      `Could not read the pod events: ${HELD}`,
    ),
  )
  expect(readObjects).toHaveBeenCalledTimes(1)
  act(() => again.result.current.refresh())
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(2))
})

it("uses the same wording for a remembered 403 on Pods of an added workload too", async () => {
  const { readObjects, context } = setup()
  const open = async () => {
    const view = renderHook(() => useLogWorkloads(context, true))
    act(() =>
      view.result.current.add({
        key: "w1",
        namespace: "shop",
        selector: "app=web",
      } as LogWorkload),
    )
    await waitFor(() =>
      expect(view.result.current.found.get("w1")?.error).toBeTruthy(),
    )
    return view
  }
  const first = await open()
  expect(first.result.current.found.get("w1")?.error).toBe("forbidden")
  first.unmount()
  const again = await open()
  expect(again.result.current.found.get("w1")?.error).toBe(HELD)
  expect(readObjects).toHaveBeenCalledTimes(1)
  act(() => again.result.current.refresh())
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(2))
})
