import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useOpenLink } from "@/adapter/in/hooks/useOpenLink"

function setup() {
  const openUrl = vi.fn<(url: string) => Promise<void>>(async () => {})
  const report = vi.fn<(notice: string) => void>()
  const { result } = renderHook(() => useOpenLink({ openUrl }, report))
  const request = (url: string) => {
    let accepted = false
    act(() => {
      accepted = result.current.request(url)
    })
    return accepted
  }
  return { openUrl, report, result, request }
}

it("shows the full URL and does not open until confirmed, then opens exactly the shown URL", async () => {
  const { openUrl, result, request } = setup()
  expect(result.current.question).toBeNull()

  expect(request("https://user:pass@example.com/a?b=c#d")).toBe(true)
  expect(result.current.question?.question).toBe(
    "Open this link in your browser? https://example.com/a?b=c#d",
  )
  expect(openUrl).not.toHaveBeenCalled()

  await act(() => result.current.open())
  expect(openUrl.mock.calls).toEqual([["https://example.com/a?b=c#d"]])
})

it("refuses anything but http and https without asking, and shows the reason", async () => {
  const { openUrl, report, result, request } = setup()
  for (const url of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "mailto:a@example.com",
    "x",
  ]) {
    expect(request(url), url).toBe(false)
    expect(report).toHaveBeenLastCalledWith(
      "Could not open the link: only http and https links open",
    )
  }
  expect(result.current.question).toBeNull()
  await act(() => result.current.open())
  expect(openUrl).not.toHaveBeenCalled()
})

it("shows the reason when the browser cannot be opened, and clears it on the next attempt", async () => {
  const { openUrl, report, result, request } = setup()
  openUrl.mockRejectedValueOnce(new Error("no browser"))
  request("http://example.com/c")
  await act(() => result.current.open())
  expect(report).toHaveBeenLastCalledWith("Could not open the link: no browser")

  request("http://example.com/c")
  expect(report).toHaveBeenLastCalledWith("")
})
