import { cleanup, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { RoutesSection } from "@/adapter/in/components/overview/RoutesSection"

afterEach(cleanup)

type Props = ComponentProps<typeof RoutesSection>

const row = (host: string, target: object | null) =>
  ({
    key: host,
    host,
    path: "/",
    backend: null,
    status: null,
    target,
  }) as unknown as Props["rows"][number]

const show = (rows: Props["rows"]) =>
  render(
    <RoutesSection
      rows={rows}
      problem=""
      note=""
      readAt={null}
      trace={vi.fn()}
      test={vi.fn()}
      openRelated={vi.fn()}
    />,
  )

it("omits the Trace column when there is not a single traceable route", () => {
  show([row("*", null)])
  expect(screen.queryByRole("columnheader", { name: "Trace" })).toBeNull()
  cleanup()
  show([row("*", null), row("shop.example.com", { path: "/" })])
  screen.getByRole("columnheader", { name: "Trace" })
  screen.getByRole("button", { name: "Trace shop.example.com/" })
  screen.getByRole("button", { name: "Test shop.example.com/" })
})
