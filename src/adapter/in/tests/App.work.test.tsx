import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  chooseAction,
  fakeApi,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not run in jsdom, so replace them with the components in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

// There is no work screen yet, so register two samples with one input each and verify how the
// container behaves.
interface Sample {
  title: string
  dirty: boolean
  discard: () => void
  text: string
  setText: (text: string) => void
  toEvents?: () => void
}
function useSample(title: string): Sample {
  const [text, setText] = useState("")
  return {
    title,
    dirty: text !== "",
    discard: () => setText(""),
    text,
    setText,
  }
}
vi.mock("@/adapter/in/hooks/useDetailWorks", () => ({
  useDetailWorks: ({ openTab }: DetailContext) => ({
    first: { ...useSample("First work"), toEvents: () => openTab("events") },
    second: useSample("Second work"),
  }),
}))
vi.mock("@/adapter/in/components/DetailWork", () => ({
  DetailWork: ({
    id,
    works,
  }: {
    id: string
    works: Record<string, Sample>
  }) => (
    <>
      <input
        aria-label={`${id} input`}
        value={works[id].text}
        onChange={(event) => works[id].setText(event.target.value)}
      />
      <button type="button" onClick={works[id].toEvents}>
        To events
      </button>
    </>
  ),
}))
vi.mock("@/adapter/in/hooks/useDetailActions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/adapter/in/hooks/useDetailActions")>()
  const open = (
    { openWork }: DetailActionContext,
    id: string,
  ): DetailAction => ({
    id,
    label: `Open ${id}`,
    group: "inspect",
    primary: false,
    changes: false,
    disabled: null,
    select: () => openWork(id),
  })
  return {
    ...actual,
    useDetailActions: (context: DetailActionContext) => [
      ...actual.useDetailActions(context),
      open(context, "first"),
      open(context, "second"),
    ],
  }
})

afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", { name })
const back = () => fireEvent.click(button("Back to Pod pods-1"))
const write = (id = "first") =>
  fireEvent.change(screen.getByRole("textbox", { name: `${id} input` }), {
    target: { value: "draft" },
  })
const workTitle = () =>
  screen.queryByRole("heading", { name: /work$/ })?.textContent ?? null

it("moves focus to the title and hides the tabs on open, and returns to Actions on Back, without asking when there is no input", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  const actions = await chooseAction("Open first")
  expect(document.activeElement?.textContent).toBe("First work")
  expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull()

  back()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(workTitle()).toBeNull()
  expect(document.activeElement).toBe(actions)
  expect(screen.getByRole("tab", { name: "Overview" })).toBeTruthy()
})

it("asks only about that screen's input on Back, keeping the connected terminal and YAML edits without asking", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const edited = `${manifestText()}# edited\n`
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: edited },
  })
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(button("Shell"))
  await act(async () => {})

  await chooseAction("Open first")
  back()
  expect(screen.queryByRole("alert")).toBeNull()
  expect(terminals.closed).toBe(0)
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(manifestText()).toBe(edited)

  await chooseAction("Open first")
  write()
  back()
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain("Discard unsaved changes?")
  expect(question.textContent).not.toContain("terminal")
  fireEvent.click(button("Keep editing"))
  expect(workTitle()).toBe("First work")
  back()
  fireEvent.click(button("Discard"))
  expect(workTitle()).toBeNull()
  expect(terminals.closed).toBe(0)
  // Discarded input does not remain when reopened.
  await chooseAction("Open first")
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "first input" })
      .value,
  ).toBe("")
})

it.each([
  ["×", () => fireEvent.click(button("Close"))],
  [
    "Escape",
    () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
  ],
])(
  "asks whether the input may be discarded when closing with %s",
  async (_way, leave) => {
    await openCluster(fakeApi().api)
    await openPod()
    await chooseAction("Open first")
    write()
    leave()
    expect(screen.getByRole("alert").textContent).toContain(
      "Discard unsaved changes?",
    )
    fireEvent.click(button("Keep editing"))
    expect(workTitle()).toBe("First work")
    leave()
    fireEvent.click(button("Discard"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  },
)

it("also asks when closing the tab or switching to another work screen with input left", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  await chooseAction("Open first")
  write()
  await chooseAction("Open second")
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  expect(workTitle()).toBe("First work")
  fireEvent.click(button("Discard"))
  expect(workTitle()).toBe("Second work")
  expect(document.activeElement?.textContent).toBe("Second work")

  write("second")
  fireEvent.click(
    screen.getByRole("button", { name: /^Close tab|^Close dev/, hidden: true }),
  )
  expect(
    within(screen.getByRole("alert")).getByText(/discards unsaved changes/),
  ).toBeTruthy()
})

it("replaces the single bar with the close question while asking about Delete, and canceling does not bring the Delete question back", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  await chooseAction("Open first")
  write()
  fireEvent.click(button("Delete"))
  // When it disappears, the pane closes without asking, so the question also mentions the input
  // that will be discarded.
  expect(screen.getByRole("alert").textContent).toContain(
    "discards unsaved changes",
  )
  fireEvent.click(button("Close"))
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.click(button("Keep editing"))
  expect(screen.queryByRole("alert")).toBeNull()
})

it("stops the recurring reads for the overview while a work screen is open", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    const getResource = vi.spyOn(api, "getResource")
    const usage = vi.spyOn(api, "podResourceUsage")
    await openCluster(api)
    await openPod()
    await chooseAction("Open first")
    getResource.mockClear()
    usage.mockClear()
    await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 4))
    expect(getResource).not.toHaveBeenCalled()
    expect(usage).not.toHaveBeenCalled()
    back()
    await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 2))
    expect(getResource).toHaveBeenCalled()
    expect(usage).toHaveBeenCalled()
  } finally {
    cleanup()
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
})

it("moves focus to the selected tab when openTab is used from a button in the content, asking first if there is input", async () => {
  await openCluster(fakeApi().api)
  await openPod()
  const events = () => screen.getByRole("tab", { name: "Events" })
  await chooseAction("Open first")
  fireEvent.click(button("To events"))
  expect(events().getAttribute("aria-selected")).toBe("true")
  await waitFor(() => expect(document.activeElement).toBe(events()))

  // Moving to the same tab does not take focus on a later switch.
  await chooseAction("Open first")
  fireEvent.click(button("To events"))
  expect(workTitle()).toBeNull()
  const close = button("Close")
  close.focus()
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await act(async () => {})
  expect(document.activeElement).toBe(close)

  await chooseAction("Open first")
  write()
  fireEvent.click(button("To events"))
  expect(workTitle()).toBe("First work")
  fireEvent.click(button("Discard"))
  await waitFor(() => expect(document.activeElement).toBe(events()))
})
