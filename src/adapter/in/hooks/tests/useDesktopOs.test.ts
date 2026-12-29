import { renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useDesktopOs } from "@/adapter/in/hooks/useDesktopOs"

it("null until read, then returns the read OS; reads only once", async () => {
  const os = vi.fn(async () => "linux" as const)
  const desktop = { os }
  const { result, rerender } = renderHook(() => useDesktopOs(desktop))

  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current).toBe("linux"))
  rerender()
  expect(os).toHaveBeenCalledTimes(1)
})

it("stays null if unreadable", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  const desktop = { os: () => Promise.reject(new Error("ipc down")) }
  const { result } = renderHook(() => useDesktopOs(desktop))

  await waitFor(() => expect(error).toHaveBeenCalled())
  expect(result.current).toBeNull()
  error.mockRestore()
})
