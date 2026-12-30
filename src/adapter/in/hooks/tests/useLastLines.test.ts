import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useLastLines } from "@/adapter/in/hooks/useLastLines"

afterEach(cleanup)

const POD = { namespace: "shop", name: "web-0", uid: "u-1" }

function setup() {
  const answers: {
    resolve: (log: string) => void
    reject: (e: Error) => void
  }[] = []
  const readLogTail = vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        answers.push({ resolve, reject })
      }),
  )
  const { result, rerender } = renderHook(
    (pod: typeof POD) => useLastLines({ readLogTail }, "c-1", pod),
    { initialProps: POD },
  )
  return { answers, readLogTail, result, rerender }
}

it("reads the last 20 lines of the requested run only when clicked, does not send twice until they arrive, and allows retrying after a failure", async () => {
  const { answers, readLogTail, result } = setup()
  expect(readLogTail).not.toHaveBeenCalled()
  act(() => result.current.read("app", true))
  expect(result.current.of("app")).toEqual({ state: "reading" })
  act(() => result.current.read("app", true))
  expect(readLogTail.mock.calls).toEqual([
    [
      "c-1",
      {
        namespace: "shop",
        pod: "web-0",
        uid: "u-1",
        container: "app",
        previous: true,
      },
      20,
    ],
  ])
  await act(async () => answers[0].reject(new Error("forbidden")))
  expect(result.current.of("app")).toEqual({
    state: "failed",
    reason: "forbidden",
  })
  act(() => result.current.read("app", true))
  await act(async () => answers[1].resolve("plain\n"))
  expect(result.current.of("app")).toEqual({
    state: "read",
    lines: [{ time: "", text: "plain" }],
  })
  // Does not affect other containers.
  expect(result.current.of("proxy")).toBeUndefined()
})

it("does not show results arriving after closing, or earlier results arriving for a recreated Pod of the same name", async () => {
  const { answers, result, rerender } = setup()
  act(() => result.current.read("app", true))
  act(() => result.current.hide("app"))
  await act(async () => answers[0].resolve("old\n"))
  expect(result.current.of("app")).toBeUndefined()

  act(() => result.current.read("app", true))
  rerender({ ...POD, uid: "u-2" })
  expect(result.current.of("app")).toBeUndefined()
  await act(async () => answers[1].resolve("old\n"))
  expect(result.current.of("app")).toBeUndefined()
})
