import { act, renderHook } from "@testing-library/react"
import { expect, it } from "vitest"
import { useClosingValue } from "@/adapter/in/hooks/useClosingValue"

it("keeps the previous value after closing until the close finishes", () => {
  const { result, rerender } = renderHook(
    ({ value }: { value: string | null }) => useClosingValue(value),
    { initialProps: { value: null as string | null } },
  )
  expect(result.current).toMatchObject({ shown: null, open: false })

  rerender({ value: "web" })
  expect(result.current).toMatchObject({ shown: "web", open: true })

  // While closing, draw the previous value, and clear it once closed
  rerender({ value: null })
  expect(result.current).toMatchObject({ shown: "web", open: false })
  act(() => result.current.onClosed())
  expect(result.current).toMatchObject({ shown: null, open: false })
})

it("reopening during close shows the new value, and a late close completion does not clear it", () => {
  const { result, rerender } = renderHook(
    ({ value }: { value: string | null }) => useClosingValue(value),
    { initialProps: { value: "web" as string | null } },
  )
  rerender({ value: null })
  rerender({ value: "db" })
  expect(result.current).toMatchObject({ shown: "db", open: true })
  act(() => result.current.onClosed())
  expect(result.current).toMatchObject({ shown: "db", open: true })
})
