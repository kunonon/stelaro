import { expect, it } from "vitest"
import { includesNamespace, scheduleLines } from "@/domain/backups"
import type { Listed } from "@/domain/read-note"

const listed = (...items: unknown[]): Listed => ({
  items,
  error: "",
  truncated: false,
})

const schedule = (
  name: string,
  template: unknown = {},
  extra: Record<string, unknown> = {},
) => ({
  metadata: { name, namespace: "velero" },
  spec: { template, ...extra },
})

const backup = (
  name: string,
  phase: string,
  day: number,
  spec: unknown = {},
  from = "daily",
  namespace = "velero",
) => ({
  metadata: {
    name,
    namespace,
    labels: { "velero.io/schedule-name": from },
  },
  spec,
  status: { phase, completionTimestamp: `2026-12-0${day}T00:00:00Z` },
})

it("the target is decided by included and excluded, and patterns are undecidable", () => {
  const cases: [unknown, string][] = [
    [{}, "yes"],
    [{ includedNamespaces: ["*"] }, "yes"],
    [{ includedNamespaces: ["shop"] }, "yes"],
    [{ includedNamespaces: ["other"] }, "no"],
    [{ includedNamespaces: ["sh*"] }, "unknown"],
    [{ excludedNamespaces: ["shop"] }, "no"],
    [{ excludedNamespaces: ["sh?p"] }, "unknown"],
    [{ includedNamespaces: ["other"], excludedNamespaces: ["x*"] }, "no"],
  ]
  for (const [spec, expected] of cases)
    expect(includesNamespace(spec, "shop"), JSON.stringify(spec)).toBe(expected)
})

it("picks the last Completed from Backups that themselves include this namespace", () => {
  const [line] = scheduleLines(
    "shop",
    listed(schedule("daily")),
    listed(
      // A Backup from before the Schedule's target was later widened.
      backup("narrow", "Completed", 5, { includedNamespaces: ["other"] }),
      backup("good", "Completed", 2),
      backup("before", "Failed", 1),
      backup("after", "PartiallyFailed", 3),
      {
        ...backup("invalid", "FailedValidation", 4),
        status: {
          phase: "FailedValidation",
          startTimestamp: "2026-12-04T00:00:00Z",
          validationErrors: ["no location"],
        },
      },
      backup("running", "InProgress", 6),
      backup("foreign", "Completed", 7, {}, "daily", "velero-2"),
    ),
  )
  expect(line.completed).toEqual({ name: "good", at: "2026-12-02T00:00:00Z" })
  expect(line.failures).toEqual({
    count: 2,
    name: "invalid",
    at: "2026-12-04T00:00:00Z",
    reason: "no location",
  })
  expect(line.completedNote).toBe("")
})

it("does not show Schedules that do not include it, keeping paused, filtered and undecidable ones apart", () => {
  const lines = scheduleLines(
    "shop",
    listed(
      schedule("not-here", { includedNamespaces: ["other"] }),
      schedule("daily", { labelSelector: {} }, { paused: true }),
      schedule("glob", { includedNamespaces: ["s*"] }),
      schedule("scoped", {
        excludedNamespaceScopedResources: ["persistentvolumeclaims"],
      }),
    ),
    listed(),
  )
  expect(
    lines.map(({ name, paused, included, filters, completedNote }) => [
      name,
      paused,
      included,
      filters,
      completedNote,
    ]),
  ).toEqual([
    [
      "daily",
      true,
      "yes",
      ["Filtered by label selector"],
      "No Completed Backup of this namespace was found",
    ],
    [
      "glob",
      false,
      "unknown",
      [],
      "No Completed Backup of this namespace was found",
    ],
    [
      "scoped",
      false,
      "yes",
      ["Filtered by resource type"],
      "No Completed Backup of this namespace was found",
    ],
  ])
})

it("says neither none nor last when Backups are unreadable or cut off, or the name is long", () => {
  const note = (backups: Listed, name = "daily") =>
    scheduleLines("shop", listed(schedule(name)), backups)[0].completedNote
  expect(note({ items: null, error: "denied", truncated: false })).toBe(
    "Can't tell: Backups were not read",
  )
  expect(note({ items: [], error: "", truncated: true })).toBe(
    "Can't tell: only some Backups were read",
  )
  expect(
    note({
      items: [backup("good", "Completed", 2)],
      error: "",
      truncated: true,
    }),
  ).toBe("Only some Backups were read, so a later one may exist")
  expect(note(listed(), "x".repeat(64))).toContain("too long")
})
