import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { AppMetrics } from "@/adapter/in/components/AppMetrics"

const base = {
  isPod: true,
  port: "8080",
  path: "/metrics",
  ports: ["8080", "9090"],
  onChange: vi.fn(),
  blocked: null,
  busy: false,
  progress: { done: 0, total: 1 },
  read: vi.fn(),
  cancel: vi.fn(),
  pods: null,
  running: 1,
  rows: [],
  openOverview: vi.fn(),
}
const button = (name: string) => screen.getByRole("button", { name })

it("disables the button while reading, and shows progress and a cancel button", () => {
  const read = vi.fn()
  const busy = {
    ...base,
    isPod: false,
    busy: true,
    progress: { done: 3, total: 10 },
    read,
  }
  const { rerender } = render(<AppMetrics {...busy} />)
  expect(button("Read").getAttribute("aria-disabled")).toBe("true")
  fireEvent.submit(button("Read").closest("form") as HTMLFormElement)
  fireEvent.click(button("Read"))
  expect(screen.getByText("Reading metrics…").textContent).toContain("3 of 10")
  expect(screen.queryByText(/^Read \d/)).toBeNull()
  // Focus is not lost even when the button is removed after reading finishes.
  button("Cancel").focus()
  rerender(<AppMetrics {...busy} busy={false} />)
  expect(document.activeElement).toBe(button("Read"))
})

it("tabulates the values read, and states the Pods that could not be read and that it was cut off", () => {
  const pod = (name: string, readAt: number | null, error = "") => ({
    name,
    uid: name,
    before: null,
    now: readAt === null ? null : { readAt, samples: [], truncated: true },
    error,
  })
  render(
    <AppMetrics
      {...base}
      isPod={false}
      running={34}
      pods={[pod("web-1", 1), pod("web-2", null, "HTTP 401")]}
      rows={[
        {
          key: "hits{}",
          name: "hits",
          labels: "",
          kind: "counter",
          cumulative: true,
          cells: [{ value: "12", rate: "" }, null],
        },
      ]}
    />,
  )
  expect(screen.getByText("Could not read web-2: HTTP 401")).toBeTruthy()
  expect(screen.getByText("Only 2 of 34 running pods were read.")).toBeTruthy()
  expect(screen.getByText(/The answer of web-1 was too large/)).toBeTruthy()
  expect(screen.getByText(/Read again to see how fast/)).toBeTruthy()
  expect(screen.getByRole("columnheader", { name: "web-1" })).toBeTruthy()
  expect(screen.queryByRole("columnheader", { name: "web-2" })).toBeNull()
  expect(screen.getByRole("cell", { name: "12" })).toBeTruthy()
  fireEvent.change(screen.getByRole("textbox", { name: "Filter metrics" }), {
    target: { value: "zzz" },
  })
  expect(screen.getByText("0 of 1")).toBeTruthy()
})
