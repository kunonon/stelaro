import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { CRD_CHECK_MS, useKindReload } from "@/adapter/in/hooks/useKindReload"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const CRD = {
  apiVersion: "apiextensions.k8s.io/v1",
  kind: "CustomResourceDefinition",
  metadata: { name: "widgets.example.com" },
}

it("waits for the created CRD to become Established before reloading the kinds", async () => {
  vi.useFakeTimers()
  let status = "False"
  const readObject = vi.fn(async () => ({
    kind: "read" as const,
    readAt: 0,
    object: { status: { conditions: [{ type: "Established", status }] } },
  }))
  const retry = vi.fn()
  const { result } = renderHook(() =>
    useKindReload(
      { readObject } as unknown as Pick<ClusterApi, "readObject">,
      "c1",
      { kinds: [], failed: [], loading: false, retry },
      null,
    ),
  )
  const done = result.current.created(CRD)
  await act(() => vi.advanceTimersByTimeAsync(CRD_CHECK_MS))
  expect(retry).not.toHaveBeenCalled()
  status = "True"
  await act(() => vi.advanceTimersByTimeAsync(CRD_CHECK_MS))
  await done
  expect(readObject).toHaveBeenCalledTimes(2)
  expect(retry).toHaveBeenCalledTimes(1)
})

it("does not reload for creations other than CRDs, nor for unknown words before the first successful read", async () => {
  const retry = vi.fn()
  const readObject = vi.fn()
  const { result, rerender } = renderHook(
    ({ kinds }) =>
      useKindReload(
        { readObject },
        "c1",
        { kinds, failed: [], loading: false, retry },
        "Widget",
      ),
    { initialProps: { kinds: null as [] | null } },
  )
  await result.current.created({ apiVersion: "v1", kind: "Pod" })
  expect(readObject).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
  rerender({ kinds: [] })
  expect(retry).toHaveBeenCalledTimes(1)
  rerender({ kinds: [] })
  expect(retry).toHaveBeenCalledTimes(1)
})
