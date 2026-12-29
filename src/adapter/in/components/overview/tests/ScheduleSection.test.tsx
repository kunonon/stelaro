import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ScheduleSection } from "@/adapter/in/components/overview/ScheduleSection"

afterEach(cleanup)

const NOW = Date.parse("2026-12-23T12:00:30Z")
const show = (spec: object, status: object = {}) =>
  render(
    <ScheduleSection
      cronJob={{
        metadata: { creationTimestamp: "2026-12-23T11:59:00Z" },
        spec: { schedule: "0 22 * * *", ...spec },
        status,
      }}
      namespace="shop"
      now={NOW}
      readAt={NOW}
      openRelated={() => null}
    />,
  )

it("shows the expression, time zone and next time in both the CronJob's time zone and the local one", () => {
  show({ timeZone: "Asia/Tokyo" })
  expect(screen.getByText("0 22 * * *")).toBeTruthy()
  expect(
    screen.getByText(
      /^2026-12-23 22:00 Asia\/Tokyo \(.* local time\), in 59m$/,
    ),
  ).toBeTruthy()
})

it("writes that the time assumes UTC when there is no timeZone", () => {
  show({})
  expect(screen.getByText(/^Not set\. These times assume UTC\./)).toBeTruthy()
  expect(screen.getByText(/if the controller uses UTC$/)).toBeTruthy()
})

it("writes that it does not run while suspended", () => {
  show({ timeZone: "UTC", suspend: true })
  expect(screen.getByText(/No jobs start until this CronJob/)).toBeTruthy()
  expect(screen.getByText("None while suspended")).toBeTruthy()
})

it("when delayed, shows the run that did not start and the reason", () => {
  show(
    { schedule: "0 * * * *", timeZone: "UTC", concurrencyPolicy: "Forbid" },
    {
      lastScheduleTime: "2026-12-23T09:00:00Z",
      active: [{ name: "nightly-1" }],
    },
  )
  expect(screen.getByText(/^Overdue 120m\. The run at/)).toBeTruthy()
  expect(screen.getByText(/^nightly-1 is still running/)).toBeTruthy()
  expect(screen.getByText("Running job")).toBeTruthy()
  expect(screen.getByText("nightly-1")).toBeTruthy()
})

it("does not color a run past its starting deadline red, and says it will not start and is normal if suspended then", () => {
  show(
    { schedule: "0 * * * *", timeZone: "UTC", startingDeadlineSeconds: 20 },
    { lastScheduleTime: "2026-12-23T09:00:00Z" },
  )
  expect(screen.queryByText(/Overdue/)).toBeNull()
  expect(
    screen.getByText(/did not start.*expected if the CronJob was suspended/)
      .className,
  ).not.toContain("destructive")
})

it("for an unreadable expression, shows why the next time cannot be determined", () => {
  show({ schedule: "@every 1h" })
  expect(
    screen.getByText(/^Can't be determined: @every counts from/),
  ).toBeTruthy()
})
