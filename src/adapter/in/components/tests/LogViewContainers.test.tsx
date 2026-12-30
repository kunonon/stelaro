import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { LogView } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import { DEFAULT_SETTINGS } from "@/domain/settings"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

afterEach(cleanup)

it("adds (ephemeral) to the option name of a container added by Debug, and passes only the name when chosen", () => {
  const onContainerChange = vi.fn()
  render(
    <LogView
      podChoice={null}
      containers={["app", "debugger-abcde"]}
      ephemeralContainers={["debugger-abcde"]}
      container="app"
      lines={[]}
      status="streaming"
      error=""
      reconnecting=""
      dropped={false}
      options={DEFAULT_OPTIONS}
      onContainerChange={onContainerChange}
      onOptionsChange={() => {}}
      reading={readingOf()}
      waiting=""
      onRetry={() => {}}
    />,
  )
  expect(screen.getByRole("option", { name: "app" })).toBeTruthy()
  const option = screen.getByRole<HTMLOptionElement>("option", {
    name: "debugger-abcde (ephemeral)",
  })
  expect(option.value).toBe("debugger-abcde")
  fireEvent.change(option.closest("select") as HTMLSelectElement, {
    target: { value: "debugger-abcde" },
  })
  expect(onContainerChange).toHaveBeenCalledWith("debugger-abcde")
})
