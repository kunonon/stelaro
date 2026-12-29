import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useContainerChoice } from "@/adapter/in/components/container-choice"

afterEach(cleanup)

const open = (names: string[], preferred: string, shown = true) =>
  renderHook(
    (props) => {
      const { choose, ...choice } = useContainerChoice(
        props.names,
        props.preferred,
        props.shown,
      )
      return { choose, choice }
    },
    { initialProps: { names, preferred, shown } },
  )

it("follows the annotation until the tab is opened, and keeps the choice when the annotation changes after it is fixed", () => {
  const names = ["app", "sidecar"]
  const { result, rerender } = open(names, "app", false)
  rerender({ names, preferred: "sidecar", shown: false })
  expect(result.current.choice.name).toBe("sidecar")
  rerender({ names, preferred: "sidecar", shown: true })
  rerender({ names, preferred: "app", shown: true })
  expect(result.current.choice).toEqual({ name: "sidecar", missing: false })
  // The same when leaving the tab and coming back while still not read
  rerender({ names: [], preferred: "", shown: true })
  expect(result.current.choice.name).toBe("")
  rerender({ names, preferred: "app", shown: false })
  expect(result.current.choice.name).toBe("sidecar")
})

it("keeps the reason for picking the first one when the annotated name is missing, clears it when the user chooses, and decides again when the choice disappears", () => {
  const names = ["app", "sidecar"]
  const { result, rerender } = open(names, "gone")
  rerender({ names, preferred: "gone", shown: true })
  expect(result.current.choice).toEqual({ name: "app", missing: true })
  act(() => result.current.choose("sidecar"))
  expect(result.current.choice).toEqual({ name: "sidecar", missing: false })
  rerender({ names: ["app"], preferred: "gone", shown: true })
  expect(result.current.choice).toEqual({ name: "app", missing: true })
})
