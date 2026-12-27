import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { RunLocallyWork } from "@/adapter/in/components/works/RunLocallyWork"
import type {
  LocalForwardLine,
  LocalVariableLine,
  RunLocallyWork as Work,
} from "@/adapter/in/hooks/useRunLocallyWork"

afterEach(cleanup)

const line = (extra: Partial<LocalForwardLine> = {}): LocalForwardLine => ({
  key: "api",
  namespace: "app",
  name: "api",
  port: 80,
  localPort: null,
  variables: ["API"],
  starting: false,
  error: "",
  onForward: vi.fn(),
  ...extra,
})
const variable = (
  extra: Partial<LocalVariableLine> = {},
): LocalVariableLine => ({
  name: "API",
  original: "api:80",
  value: "api:80",
  reason: "",
  secretKey: null,
  unlisted: null,
  changed: false,
  waiting: [],
  notes: [],
  reading: false,
  error: "",
  ...extra,
})
const onForwardAll = vi.fn()
const view = (work: Partial<Work>, denied: string | null = null) => (
  <RunLocallyWork
    work={{
      title: "Run locally",
      dirty: false,
      discard: vi.fn(),
      namespace: "app",
      containers: [{ name: "app", role: "container" }],
      container: "app",
      onContainerChange: vi.fn(),
      variables: [variable()],
      forwards: [],
      onForwardAll,
      unchecked: "",
      file: { text: "", ambiguous: [] },
      note: "",
      error: "",
      loading: false,
      onReadAgain: vi.fn(),
      ...work,
    }}
    denied={denied}
    onCopy={async () => {}}
  />
)
const button = (name: string) => screen.getByRole("button", { name })

it("keeps focus on the same row when Forward is removed, and on the heading when the List keys row is replaced by per-key rows", () => {
  const keys = variable({
    name: "All keys of Secret/db",
    original: null,
    value: null,
    unlisted: "db",
    onListKeys: vi.fn(),
  })
  const { rerender } = render(view({ forwards: [line()], variables: [keys] }))
  act(() => button("Forward svc/api:80").focus())
  rerender(view({ forwards: [line({ localPort: 8080 })], variables: [keys] }))
  expect(document.activeElement).toBe(
    screen.getByText("127.0.0.1:8080").closest("li"),
  )

  act(() => button("List keys of Secret db").focus())
  rerender(view({ variables: [variable({ name: "PASSWORD" })] }))
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Variables" }),
  )
})

it("uses the no-permission reason only on rows in the same namespace, and Forward all starts the remaining rows", () => {
  const own = line()
  const remote = line({ key: "redis", name: "redis", namespace: "data" })
  const { rerender } = render(view({ forwards: [own, remote] }, "Not allowed."))
  const disabled = (name: string) =>
    button(name).getAttribute("aria-disabled") === "true"
  expect(disabled("Forward svc/api:80")).toBe(true)
  expect(disabled("Forward svc/redis:80 in namespace data")).toBe(false)
  fireEvent.click(button("Forward all"))
  expect(onForwardAll).toHaveBeenCalledExactlyOnceWith([remote])

  rerender(
    view({ forwards: [own, { ...remote, localPort: 6379 }] }, "Not allowed."),
  )
  expect(disabled("Forward all")).toBe(true)
})

it("does not assert that nothing is pointed to when a Service cannot be checked or there is a variable with an unknown value", () => {
  const none =
    "No variable points to a Service in a form that can be rewritten."
  const { rerender } = render(view({}))
  expect(screen.getByText(none)).toBeTruthy()
  rerender(view({ unchecked: "services is forbidden" }))
  expect(
    screen.getByText(
      "Can't check which variables point to Services: services is forbidden",
    ),
  ).toBeTruthy()
  rerender(view({ variables: [variable({ original: null, value: null })] }))
  expect(screen.queryByText(none)).toBeNull()
  expect(screen.getByText(/^No variable with a known value/)).toBeTruthy()
  rerender(view({ variables: [], error: "connection lost" }))
  expect(screen.queryByText(/^No /)).toBeNull()
})

it("adds the variable name to the accessible name of the button that expands a long value", () => {
  render(view({ variables: [variable({ original: "x".repeat(400) })] }))
  fireEvent.click(button("Show the whole value of API"))
  expect(button("Show less of API")).toBeTruthy()
})

it("while waiting for a Secret value, key names, or a forward, shows on the pressed row what it is doing and blocks a second press", () => {
  const onReveal = vi.fn()
  const onListKeys = vi.fn()
  const forward = line({ starting: true })
  render(
    view({
      forwards: [forward],
      variables: [
        variable({ name: "PASS", value: null, reading: true, onReveal }),
        variable({
          name: "All keys of Secret/db",
          unlisted: "db",
          reading: true,
          onListKeys,
        }),
      ],
    }),
  )
  screen.getByText("Reading the value…")
  screen.getByText("Reading the key names…")
  screen.getByText("Starting…")
  for (const name of [
    "Reveal PASS",
    "List keys of Secret db",
    "Forward svc/api:80",
  ]) {
    expect(button(name).getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(button(name))
  }
  expect(onReveal).not.toHaveBeenCalled()
  expect(onListKeys).not.toHaveBeenCalled()
  expect(forward.onForward).not.toHaveBeenCalled()
})
