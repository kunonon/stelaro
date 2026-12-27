import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import { fakeSettings } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClusterContext } from "@/domain/cluster"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const CONTEXT: ClusterContext = {
  name: "dev",
  server: "https://dev.example.com",
  current: true,
  command: null,
}

// Apart from the two requests needed to connect and show the screen, make all requests ones that
// never answer. Only the component that shows the Tooltip needs rendering, so the list content is
// not needed.
const api = new Proxy(
  {
    listContexts: async () => ({
      contexts: [CONTEXT],
      missing: null,
      skipped: [],
    }),
    connect: async (_source: unknown, context: string) => ({
      kind: "connected" as const,
      connection: { id: "c1", context, server: "https://dev.example.com" },
    }),
  } as Partial<ClusterApi>,
  {
    get: (target, key) =>
      key in target
        ? target[key as keyof ClusterApi]
        : () => new Promise(() => {}),
  },
) as ClusterApi

const { store } = fakeSettings()

function hover(element: HTMLElement) {
  fireEvent.pointerEnter(element, { pointerType: "mouse" })
  fireEvent.mouseEnter(element)
  fireEvent.mouseMove(element)
}

it("has a Provider at the top level of App, so moving to the next button after the first name appears shows its name without waiting", async () => {
  render(
    <App api={api} desktop={fakeDesktopApi().desktop} settingsStore={store} />,
  )
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  const refresh = await screen.findByRole("button", { name: "Refresh" })
  const settings = screen.getByRole("button", { name: "Global Settings" })

  vi.useFakeTimers()
  hover(settings)
  act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(
    screen.getByText("Global Settings", {
      selector: "[data-slot=tooltip-content]",
    }),
  ).toBeTruthy()

  fireEvent.pointerLeave(settings, { pointerType: "mouse" })
  fireEvent.mouseLeave(settings)
  act(() => {
    vi.advanceTimersByTime(50)
  })
  hover(refresh)
  act(() => {
    vi.advanceTimersByTime(0)
  })
  expect(
    screen.getByText("Refresh", { selector: "[data-slot=tooltip-content]" }),
  ).toBeTruthy()
})
