import { expect, it } from "vitest"
import { runState } from "@/domain/cron-schedule"
import {
  NAMESPACE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
} from "@/domain/resource"
import { fieldsFor, listFieldsOf } from "@/domain/row-fields"

it("passes a field list only to the Pod list, and selects no fields when it is empty", () => {
  expect(fieldsFor(POD_KIND, ["metadata/labels"])).toEqual(["metadata/labels"])
  expect(fieldsFor(NAMESPACE_KIND, ["metadata/labels"])).toBeUndefined()
  expect(fieldsFor(POD_KIND, [])).toBeUndefined()
})

it("adds list fields only to kinds that need the added columns", () => {
  const kind = (label: string) =>
    RESOURCE_KINDS.find((kind) => kind.label === label) as ResourceKind
  expect(listFieldsOf(kind("CronJobs"))).toEqual(
    expect.arrayContaining(["metadata/labels", "spec/schedule"]),
  )
  expect(listFieldsOf(kind("Pods"))).toContain("status/phase")
  // Adding fields outside metadata puts the whole resource on the row.
  expect(
    listFieldsOf(kind("Jobs")).every((field) => field.startsWith("metadata/")),
  ).toBe(true)
})

it.each([
  [{ startingDeadlineSeconds: 20 }, {}, "next"],
  [
    { startingDeadlineSeconds: 20, concurrencyPolicy: "Forbid" },
    { active: [{ name: "job-1" }] },
    "overdue",
  ],
])(
  "the fields a CronJob list reads decide the same state as the whole object: %o",
  (spec, status, expected) => {
    const cronJobs = RESOURCE_KINDS.find(
      ({ label }) => label === "CronJobs",
    ) as ResourceKind
    const fields = listFieldsOf(cronJobs) ?? []
    const read = (part: string, value: object) =>
      Object.fromEntries(
        Object.entries(value).filter(([key]) =>
          fields.some((field) => `${field}/`.startsWith(`${part}/${key}/`)),
        ),
      )
    const row = {
      metadata: { creationTimestamp: "2026-12-23T00:00:00Z" },
      spec: read("spec", { schedule: "0 * * * *", timeZone: "UTC", ...spec }),
      status: read("status", {
        lastScheduleTime: "2026-12-23T08:00:00Z",
        ...status,
      }),
    }
    expect(runState(row, Date.parse("2026-12-23T12:00:30Z")).kind).toBe(
      expected,
    )
  },
)
