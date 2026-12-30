import { act, cleanup, renderHook } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import {
  PROGRESS_FAST_MS,
  PROGRESS_LIMIT_MS,
} from "@/adapter/in/hooks/useProgress"
import type { ReadNow } from "@/adapter/in/hooks/useResourceDetail"
import {
  type SaveWatch,
  saveWatch,
  useSaveProgress,
} from "@/adapter/in/hooks/useSaveProgress"
import { RefusedError } from "@/domain/refused"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const deployment = (generation: number, updatedReplicas: number) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { uid: "u1", generation },
  spec: { replicas: 2 },
  status: {
    observedGeneration: generation,
    replicas: 2,
    updatedReplicas,
    availableReplicas: 2,
  },
})
function watch(after = deployment(2, 0)) {
  const answer = { value: deployment(2, 1) as unknown }
  const reads: boolean[] = []
  const refresh: ReadNow = async ({ pods = false } = {}) => {
    reads.push(pods)
    if (answer.value instanceof RefusedError) throw answer.value
    return answer.value
  }
  const hook = renderHook(
    ({ active }) => {
      const [save, setSave] = useState<SaveWatch | null>(null)
      return {
        save,
        setSave,
        ...useSaveProgress({ save, onChange: setSave, active, refresh }),
      }
    },
    { initialProps: { active: true } },
  )
  act(() => hook.result.current.setSave(saveWatch(1, deployment(1, 2), after)))
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  return { ...hook, answer, reads, pass }
}

it("keeps reading the object until rolled out, then stops, reading the Pod list along with it only every 10 seconds", async () => {
  const { result, answer, reads, pass } = watch()
  await pass(0)
  expect(result.current.line).toMatchObject({
    tone: "progress",
    text: "Updating: 1 of 2 updated",
  })
  await pass(AUTO_REFRESH_MS)
  expect(reads.length).toBe(AUTO_REFRESH_MS / PROGRESS_FAST_MS + 1)
  expect(reads.filter(Boolean)).toHaveLength(2)

  answer.value = deployment(2, 2)
  await pass(PROGRESS_FAST_MS)
  const total = reads.length
  expect(result.current.save?.watching).toBe(false)
  expect(result.current.line?.tone).toBe("done")
  // Even if another update starts after finishing, the conclusion of this save does not change.
  answer.value = deployment(3, 1)
  await pass(PROGRESS_LIMIT_MS)
  act(() => result.current.retry())
  await pass(PROGRESS_FAST_MS)
  expect(reads).toHaveLength(total)
  expect(result.current.line?.text).toBe("Up to date: 2 of 2 available")
})

it("reads nothing for saves that are not watched through", async () => {
  const { result, reads, pass } = watch(deployment(1, 2))
  await pass(AUTO_REFRESH_MS)
  expect(reads).toEqual([])
  expect(result.current.line).toBeNull()
})

it("stops when it disappears, and keeps reading on other failures", async () => {
  const { result, answer, reads, pass } = watch()
  answer.value = new RefusedError(null, "timed out")
  await pass(PROGRESS_FAST_MS)
  expect(result.current.line).toMatchObject({
    tone: "progress",
    text: "Still waiting",
  })
  answer.value = new RefusedError(404, "not found")
  await pass(PROGRESS_FAST_MS)
  const total = reads.length
  expect(result.current.line?.text).toBe("This resource no longer exists")
  await pass(AUTO_REFRESH_MS)
  expect(reads).toHaveLength(total)
})

it("stops reading after 10 minutes and ends the watch, which Refresh or Check again can restart", async () => {
  const { result, reads, pass } = watch()
  await pass(PROGRESS_LIMIT_MS + AUTO_REFRESH_MS)
  expect(result.current.save?.watching).toBe(false)
  expect(result.current.line?.text).toBe(
    "No change for 10 minutes. Stopped checking.",
  )
  const total = reads.length
  act(() => result.current.retry())
  await pass(0)
  expect(result.current.save?.watching).toBe(true)
  expect(reads).toHaveLength(total + 1)
})

it("does not read in a hidden tab, and re-reads on return", async () => {
  const { rerender, reads, pass } = watch()
  await pass(0)
  rerender({ active: false })
  const total = reads.length
  await pass(AUTO_REFRESH_MS)
  expect(reads).toHaveLength(total)
  rerender({ active: true })
  await pass(0)
  expect(reads).toHaveLength(total + 1)
})
