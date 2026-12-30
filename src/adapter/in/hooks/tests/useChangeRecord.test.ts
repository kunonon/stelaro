import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it } from "vitest"
import { useChangeRecord } from "@/adapter/in/hooks/useChangeRecord"
import { RefreshModeContext } from "@/adapter/in/hooks/useRefreshMode"
import { useResourceMemory } from "@/adapter/in/hooks/useResourceMemory"

afterEach(cleanup)

const object = (version: string, value: string) => ({
  metadata: { name: "a", uid: "u1", resourceVersion: version },
  data: { password: value },
})

// Also returns the memory content
const render = (secret: boolean) =>
  renderHook(
    ({ object, readAt }: { object: unknown; readAt: number }) => {
      const memory = useResourceMemory()
      const record = useChangeRecord({
        memory,
        object,
        readAt,
        secret,
        lost: false,
      })
      return { memory, record }
    },
    { initialProps: { object: object("1", "b2xk") as unknown, readAt: 1 } },
  )

it("keeps changes read after recording starts, and clearing removes them", () => {
  const { result, rerender } = render(false)
  rerender({ object: object("2", "bmV3"), readAt: 2 })
  expect(result.current.record?.recording).toBeNull()
  act(() => result.current.record?.start())
  rerender({ object: object("3", "bGF0ZXI="), readAt: 3 })
  expect(result.current.record?.recording?.entries).toMatchObject([
    { at: 3, since: 2, fields: [{ label: "data.password" }] },
  ])
  act(() => result.current.record?.clear())
  expect(result.current.record?.recording).toBeNull()
})

it("for a Secret returns no values and records none", () => {
  const { result, rerender } = render(true)
  expect(result.current.record).toBeNull()
  // There is no entry point, so it does not start. Even if it had, the read object is not added.
  act(() => result.current.memory.startRecord("u1", {}, 1))
  rerender({ object: object("2", "bmV3"), readAt: 2 })
  rerender({ object: object("3", "bGF0ZXI="), readAt: 3 })
  expect(result.current.record).toBeNull()
  expect(JSON.stringify(result.current.memory.recordingOf("u1"))).not.toMatch(
    /b2xk|bmV3|bGF0ZXI=/,
  )
})

it("in the mode that reads only when asked, the interval is null", () => {
  const { result } = renderHook(
    () =>
      useChangeRecord({
        memory: useResourceMemory(),
        object: object("1", "x"),
        readAt: 1,
        secret: false,
        lost: false,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(RefreshModeContext, { value: "paused" }, children),
    },
  )
  expect(result.current?.interval).toBeNull()
})
