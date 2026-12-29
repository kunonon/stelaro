import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { LogView } from "@/adapter/in/components/LogView"
import { readingOf } from "@/adapter/in/components/tests/log-reading"
import { DEFAULT_SETTINGS } from "@/domain/settings"

const DEFAULT_OPTIONS = {
  ...DEFAULT_SETTINGS.logView,
  autoScroll: true,
  events: false,
}

afterEach(cleanup)

it("the log region can be focused and scrolled by keyboard", () => {
  render(
    <LogView
      podChoice={null}
      containers={[]}
      container=""
      lines={[]}
      status="streaming"
      error=""
      reconnecting=""
      dropped={false}
      options={DEFAULT_OPTIONS}
      onContainerChange={() => {}}
      onOptionsChange={() => {}}
      reading={readingOf()}
      waiting=""
      onRetry={() => {}}
    />,
  )
  expect(
    screen.getByRole("log", { name: "Logs" }).getAttribute("tabindex"),
  ).toBe("0")
})
