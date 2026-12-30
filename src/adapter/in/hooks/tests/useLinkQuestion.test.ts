import { act, renderHook } from "@testing-library/react"
import { expect, it } from "vitest"
import { useLinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"

it("clears both the question and the earlier reason it could not be opened when withdrawn", async () => {
  const openUrl = () => Promise.reject(new Error("no browser"))
  const { result } = renderHook(() => useLinkQuestion({ openUrl }))
  act(() => result.current.request("https://login.example.com"))
  expect(result.current.question).not.toBeNull()
  await act(async () => result.current.confirm())
  expect(result.current.question).toBeNull()
  expect(result.current.notice).toBe("Could not open the link: no browser")
  act(() => result.current.cancel())
  expect(result.current.notice).toBe("")
})
