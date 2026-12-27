import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useWindowTheme } from "@/adapter/in/hooks/useWindowTheme"
import type { ColorScheme, Theme } from "@/domain/settings"

afterEach(() => {
  cleanup()
})

// A fake port that records what was told about the frame color scheme and the number of times the
// window was shown.
function fakeWindow() {
  const calls: (ColorScheme | null)[] = []
  const shown = { count: 0 }
  const desktop = {
    setWindowTheme: async (colorScheme: ColorScheme | null) => {
      calls.push(colorScheme)
    },
    showWindow: async () => {
      shown.count += 1
    },
  }
  return { desktop, calls, shown }
}

it("tells the window the configured color scheme on start and on change, passing null for system to defer to the OS", () => {
  const { desktop, calls } = fakeWindow()
  const { rerender } = renderHook(
    ({ theme }: { theme: Theme }) => useWindowTheme(desktop, theme, true),
    { initialProps: { theme: "system" as Theme } },
  )
  expect(calls).toEqual([null])

  rerender({ theme: "dark" })
  rerender({ theme: "dark" })
  rerender({ theme: "light" })
  rerender({ theme: "system" })
  expect(calls).toEqual([null, "dark", "light", null])
})

// If a rejection is unhandled, vitest fails the run as an unhandled rejection.
it("does not throw when telling fails", async () => {
  const desktop = {
    setWindowTheme: () => Promise.reject(new Error("unsupported")),
    showWindow: () => Promise.reject(new Error("unsupported")),
  }
  expect(() =>
    renderHook(() => useWindowTheme(desktop, "dark", true)),
  ).not.toThrow()
  await act(async () => {})
})

it("does not show the window until settings loading is decided, then shows it once after telling the scheme", async () => {
  const { desktop, calls, shown } = fakeWindow()
  const { rerender } = renderHook(
    ({ theme, settled }: { theme: Theme; settled: boolean }) =>
      useWindowTheme(desktop, theme, settled),
    { initialProps: { theme: "system" as Theme, settled: false } },
  )
  await act(async () => {})
  expect(shown.count).toBe(0)

  // The loaded color scheme and settled change in the same render.
  rerender({ theme: "light", settled: true })
  await act(async () => {})
  expect(calls).toEqual([null, "light"])
  expect(shown.count).toBe(1)

  // Even if the color scheme changes or settled wavers during a re-read, do not show it a second
  // time.
  rerender({ theme: "dark", settled: true })
  rerender({ theme: "dark", settled: false })
  rerender({ theme: "dark", settled: true })
  await act(async () => {})
  expect(shown.count).toBe(1)
})

it("does not show the window until the frame color scheme is told, and shows it even if telling fails", async () => {
  let fail: (cause: unknown) => void = () => {}
  const shown = { count: 0 }
  const desktop = {
    setWindowTheme: () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject
      }),
    showWindow: async () => {
      shown.count += 1
    },
  }
  renderHook(() => useWindowTheme(desktop, "dark", true))
  await act(async () => {})
  expect(shown.count).toBe(0)

  await act(async () => fail(new Error("unsupported")))
  expect(shown.count).toBe(1)
})
