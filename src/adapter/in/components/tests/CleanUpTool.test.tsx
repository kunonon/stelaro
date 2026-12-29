import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { CleanUpTool } from "@/adapter/in/components/tools/CleanUpTool"
import type { CleanUp } from "@/adapter/in/hooks/useCleanUp"

afterEach(cleanup)

const show = (more: Partial<CleanUp>) =>
  render(
    <CleanUpTool
      cleanUp={{
        question: "Clean up 2 finished pods on dev?",
        scope: "All namespaces",
        manyNamespaces: true,
        groups: [],
        chosen: new Set(),
        onToggle: () => {},
        count: 0,
        problems: [],
        notes: [],
        gaps: [],
        error: "",
        loading: false,
        readOnly: false,
        blocked: null,
        onReadAgain: () => {},
        onStart: () => true,
        ...more,
      }}
      onStart={() => {}}
      onCancel={() => {}}
    />,
  )

it("does not assert there are none when some range could not be read, and shows the reason", () => {
  show({ gaps: ["Could not read the pods in store: forbidden"] })
  screen.getByText("No finished pods were found in what could be read.")
  screen.getByText("Could not read the pods in store: forbidden")
  cleanup()
  show({})
  screen.getByText("There are no finished pods.")
})

it("adds the namespace to row names when reading several namespaces, and does not ask a question about 0 items when there is nothing to send", () => {
  const group = (namespace: string) => ({
    key: namespace,
    reason: "Error",
    owner: null,
    namespace,
    held: null,
    items: [],
  })
  show({
    groups: [group("shop"), group("store")],
    blocked: "Select pods first",
  })
  screen.getByRole("button", {
    name: "Show pods: Error, no controller in shop",
  })
  screen.getByRole("button", {
    name: "Show pods: Error, no controller in store",
  })
  expect(screen.getByRole("status").textContent).toBe("Select pods first")
  screen.getByRole("button", { name: "Delete pods" })
})
