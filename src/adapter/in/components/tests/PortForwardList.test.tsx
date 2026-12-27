import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  PortForwardList,
  PortForwardsButton,
} from "@/adapter/in/components/PortForwardList"
import type {
  SavedForwardRow,
  SavedForwardsView,
} from "@/adapter/in/hooks/useSavedForwards"
import type { PortForward } from "@/domain/port-forward"

afterEach(cleanup)

function forward(extra: Partial<PortForward> = {}): PortForward {
  return {
    id: 1,
    connectionId: "1",
    namespace: "default",
    target: { kind: "/Service", name: "api" },
    pod: "web",
    port: 80,
    localPort: 8080,
    tcpConnections: 0,
    error: null,
    failures: 0,
    lastFailure: null,
    ...extra,
  }
}

const LIST = {
  hostOf: () => null,
  onOpen: vi.fn(),
  onStop: vi.fn(),
  isSaved: () => false,
  onSave: vi.fn(),
}

function renderList(forwards: PortForward[]) {
  render(<PortForwardList {...LIST} forwards={forwards} />)
}

it("for a Service, adds the Pod currently connected to, and says so when no Pod matches", () => {
  renderList([forward(), forward({ id: 2, localPort: 8081, pod: null })])
  const [first, second] = screen.getAllByRole("listitem")
  expect(first.textContent).toContain("127.0.0.1:8080 → svc/api:80 via web")
  expect(second.textContent).toContain("127.0.0.1:8081 → svc/api:80, no pod")
})

it("notifies when Save is pressed, and shows Saved and disables it while the number is still the saved one", () => {
  const onSave = vi.fn()
  const running = [forward(), forward({ id: 2, localPort: 8081 })]
  render(
    <PortForwardList
      {...LIST}
      forwards={running}
      isSaved={({ id }) => id === 2}
      onSave={onSave}
    />,
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Save svc/api:80 on local port 8080" }),
  )
  expect(onSave).toHaveBeenCalledExactlyOnceWith(running[0])
  fireEvent.click(
    screen.getByRole("button", { name: "Saved svc/api:80 on local port 8081" }),
  )
  expect(onSave).toHaveBeenCalledOnce()
})

it("shows the last connection failure in red and adds the failure count unobtrusively", () => {
  renderList([
    forward({ error: "refused", failures: 3, lastFailure: "refused" }),
  ])
  expect(screen.getByText("refused").className).toContain("text-destructive")
  const count = screen.getByText("3 failed connections")
  expect(count.className).toContain("text-muted-foreground")
})

it("shows the failure count and last failure sentence unobtrusively after a later connection succeeds", () => {
  renderList([
    forward({ failures: 1, lastFailure: "pod web no longer exists" }),
  ])
  const past = screen.getByText(
    "1 failed connection. Last: pod web no longer exists",
  )
  expect(past.className).toContain("text-muted-foreground")
  expect(past.className).not.toContain("text-destructive")
})

it("does not show the failure count when no connection has failed", () => {
  renderList([forward()])
  expect(screen.queryByText(/failed connection/)).toBeNull()
})

it("notifies to open with the chosen scheme when http or https is chosen in the Open in browser menu", async () => {
  const onOpen = vi.fn()
  const opened = forward({ localPort: 8443 })
  render(
    <PortForwardList
      {...LIST}
      forwards={[opened]}
      hostOf={() => "api.staging.localhost"}
      onOpen={onOpen}
    />,
  )

  fireEvent.click(
    screen.getByRole("button", { name: "Open in browser 127.0.0.1:8443" }),
  )
  const items = await screen.findAllByRole("menuitem")
  expect(items.map((item) => item.textContent)).toEqual([
    "http://127.0.0.1:8443",
    "https://127.0.0.1:8443",
    "http://api.staging.localhost:8443",
    "https://api.staging.localhost:8443",
  ])
  // Opening the menu alone does not open it.
  expect(onOpen).not.toHaveBeenCalled()

  fireEvent.click(
    screen.getByRole("menuitem", { name: "https://127.0.0.1:8443" }),
  )
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("https://127.0.0.1:8443")
})

function status(
  forwards: PortForward[],
  extra: {
    error?: string
    unreadable?: boolean
    onGone?: () => void
    saved?: SavedForwardsView
  } = {},
) {
  return (
    <PortForwardsButton
      {...LIST}
      onForwardToHost={null}
      forwards={forwards}
      saved={{ rows: [], onStartAll: vi.fn() }}
      error=""
      unreadable={false}
      onGone={vi.fn()}
      {...extra}
    />
  )
}

it("does not show the status bar item when there is not even one", () => {
  const { container, rerender } = render(status([]))
  expect(container.textContent).toBe("")
  // An operation failure is a notice only within the list where the operation was done, so it is
  // not a reason to keep the item.
  rerender(status([], { error: "no such port forward" }))
  expect(container.textContent).toBe("")
  rerender(status([forward()]))
  expect(screen.getByRole("button", { name: "1 port forward" })).toBeTruthy()
})

it("shows the item without saying 0 when the list cannot be read, and the reason can be read by pressing it", async () => {
  render(status([], { error: "ipc down", unreadable: true }))
  fireEvent.click(
    screen.getByRole("button", { name: "Port forwards unavailable" }),
  )
  const popup = await screen.findByRole("dialog", { name: "Port forwards" })
  expect(screen.getByRole("alert").textContent).toBe("ipc down")
  expect(popup.textContent).toBe("ipc down")
})

it("requests a focus destination if the last one ends while the item has focus. Does not steal focus when it is elsewhere", () => {
  const onGone = vi.fn()
  const { rerender } = render(status([forward()], { onGone }))
  rerender(status([], { onGone }))
  expect(onGone).not.toHaveBeenCalled()

  rerender(status([forward()], { onGone }))
  screen.getByRole("button", { name: "1 port forward" }).focus()
  rerender(status([], { onGone }))
  expect(onGone).toHaveBeenCalledOnce()
})

const savedRow = (extra: Partial<SavedForwardRow> = {}): SavedForwardRow => ({
  key: "a",
  cluster: "staging",
  forward: {
    namespace: "default",
    target: { kind: "/Service", name: "api" },
    port: 80,
    localPort: 8080,
  },
  running: null,
  starting: false,
  error: "",
  onStart: vi.fn(),
  onRemove: vi.fn(),
  ...extra,
})

it("shows the count if there are saved ones even with nothing running, and adds the number of failing ones in text", () => {
  const saved = (rows: SavedForwardRow[]) => ({ rows, onStartAll: vi.fn() })
  const { rerender } = render(status([], { saved: saved([savedRow()]) }))
  expect(screen.getByRole("button", { name: "1 saved forward" })).toBeTruthy()
  rerender(
    status([forward({ error: "refused" }), forward({ id: 2 })], {
      saved: saved([savedRow()]),
    }),
  )
  expect(
    screen.getByRole("button", { name: "2 port forwards, 1 failing" }),
  ).toBeTruthy()
})

it("shows the number for running saved entries and the reason only on rows that could not be started. Keeps focus inside the list after removing the last one", async () => {
  const rows = [
    savedRow({ running: 40001 }),
    savedRow({
      key: "b",
      cluster: "production",
      error: "Local port 8080 is used by another program.",
      onUseFreePort: vi.fn(),
    }),
  ]
  const view = (rows: SavedForwardRow[]) =>
    status([], { saved: { rows, onStartAll: vi.fn() } })
  const { rerender } = render(view(rows))
  fireEvent.click(screen.getByRole("button", { name: "2 saved forwards" }))
  const popup = await screen.findByRole("dialog", { name: "Port forwards" })
  const [first, second] = screen.getAllByRole("listitem")
  expect(first.textContent).toContain("Running on 127.0.0.1:40001")
  expect(first.querySelector("[role=alert]")).toBeNull()
  expect(second.querySelector("[role=alert]")).not.toBeNull()
  expect(screen.getAllByRole("button", { name: /^Start svc/ })).toHaveLength(1)

  const remove = screen.getByRole("button", {
    name: "Remove saved svc/api:80 in production, namespace default",
  })
  act(() => remove.focus())
  rerender(view(rows.slice(0, 1)))
  expect(document.activeElement).toBe(screen.getByRole("listitem"))
  act(() => screen.getByRole("button", { name: /^Remove saved/ }).focus())
  rerender(view([]))
  expect(popup.contains(document.activeElement)).toBe(true)
})

it("keeps focus inside the list even after removing the last saved entry while some are still running", async () => {
  const view = (rows: SavedForwardRow[]) =>
    status([forward()], { saved: { rows, onStartAll: vi.fn() } })
  const { rerender } = render(view([savedRow()]))
  fireEvent.click(screen.getByRole("button", { name: "1 port forward" }))
  const popup = await screen.findByRole("dialog", { name: "Port forwards" })
  act(() => screen.getByRole("button", { name: /^Remove saved/ }).focus())
  rerender(view([]))
  expect(document.activeElement).toBe(popup)
})
