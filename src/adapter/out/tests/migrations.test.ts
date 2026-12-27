import { expect, it } from "vitest"
import {
  CURRENT_SCHEMA_VERSION,
  effectiveSchemaVersion,
  runMigrations,
  SCHEMA_MIGRATIONS,
  SCHEMA_MIN_VERSION,
  type SchemaMigration,
} from "@/adapter/out/migrations"
import { compareVersions } from "@/adapter/out/version"

// Steps to check the mechanism. Injected from tests, separate from the real steps
// (SCHEMA_MIGRATIONS).
const STEPS: SchemaMigration[] = [
  { to: "0.2.0", migrate: (data) => ({ ...data, fontSize: 13 }) },
  {
    to: "0.4.0",
    migrate: ({ fontSize, ...rest }) => ({ ...rest, font: { size: fontSize } }),
  },
]

it("registered steps are in ascending to order, and the current version equals the last step's to", () => {
  const versions = SCHEMA_MIGRATIONS.map((step) => step.to)
  for (let index = 1; index < versions.length; index++) {
    expect(compareVersions(versions[index - 1], versions[index])).toBe("older")
  }
  // When there are no steps at all, the current version equals the oldest readable version.
  expect(CURRENT_SCHEMA_VERSION).toBe(
    versions[versions.length - 1] ?? SCHEMA_MIN_VERSION,
  )
})

it("applies only the steps newer than the writing version, all in order", () => {
  const original = { theme: "dark" }

  expect(runMigrations(original, "0.1.0", STEPS)).toEqual({
    theme: "dark",
    font: { size: 13 },
  })
  // Starting from the 0.2.0 shape, the 0.2.0 step is not applied.
  expect(runMigrations({ fontSize: 20 }, "0.2.0", STEPS)).toEqual({
    font: { size: 20 },
  })
  // An intermediate version (0.3.0) receives only the newer steps.
  expect(runMigrations({ fontSize: 20 }, "0.3.0", STEPS)).toEqual({
    font: { size: 20 },
  })
  // Nothing is done to the current shape.
  expect(runMigrations({ font: { size: 9 } }, "0.4.0", STEPS)).toEqual({
    font: { size: 9 },
  })
  // The input is not rewritten.
  expect(original).toEqual({ theme: "dark" })
})

it("the version written is the app version raised to at least the current shape version", () => {
  expect(effectiveSchemaVersion("9.0.0")).toBe("9.0.0")
  expect(effectiveSchemaVersion(CURRENT_SCHEMA_VERSION)).toBe(
    CURRENT_SCHEMA_VERSION,
  )
  // Do not attach a version older than the current shape version, or an unreadable version.
  expect(effectiveSchemaVersion("0.0.1")).toBe(CURRENT_SCHEMA_VERSION)
  expect(effectiveSchemaVersion("0.2.0-beta.1")).toBe(CURRENT_SCHEMA_VERSION)
})

it("the step to 0.2.0 keeps a hand-written readOnly: true and otherwise sets false", () => {
  const step = SCHEMA_MIGRATIONS.find((s) => s.to === "0.2.0")
  expect(step?.migrate({ readOnly: true }).readOnly).toBe(true)
  expect(step?.migrate({}).readOnly).toBe(false)
  expect(step?.migrate({ readOnly: "true" }).readOnly).toBe(false)
})

it("the step to 0.5.0 discards readOnly, adds hideConsoleWindows as false and empty window and tabs", () => {
  const step = SCHEMA_MIGRATIONS.find((s) => s.to === "0.5.0")
  const original = {
    theme: "dark",
    rowDensity: "compact",
    readOnly: true,
    columns: { "/v1/pods": ["Name"] },
  }
  expect(step?.migrate(original)).toEqual({
    theme: "dark",
    rowDensity: "compact",
    hideConsoleWindows: false,
    columns: { "/v1/pods": ["Name"] },
    window: null,
    tabs: [],
    activeTab: 0,
  })
  // A readOnly that is not a boolean is also discarded along with the field.
  expect(step?.migrate({ readOnly: "yes" })).toEqual({
    hideConsoleWindows: false,
    window: null,
    tabs: [],
    activeTab: 0,
  })
  // The input is not rewritten.
  expect(original.readOnly).toBe(true)
})

it("the 0.6.0 step adds new fields with defaults, search and view to tabs, and AWS profile to targets", () => {
  const step = SCHEMA_MIGRATIONS.find((s) => s.to === "0.6.0")
  const target = { context: "dev", fingerprint: "ab12" }
  const original = {
    theme: "dark",
    tabs: [{ target }, { target: null }],
    activeTab: 1,
    // A field of the same name written by hand before 0.5.0 was an unknown field, so it is not
    // used.
    zoom: "big",
  }
  const before = structuredClone(original)
  expect(step?.migrate(original)).toEqual({
    theme: "dark",
    tabs: [
      { target: { ...target, awsProfile: null }, search: null, view: "list" },
      { target: null, search: null, view: "list" },
    ],
    activeTab: 1,
    zoom: 100,
    logView: {
      timestamps: "off",
      wrap: false,
      separators: false,
      podNames: true,
    },
    savedSearches: [],
    pinnedKinds: [],
    collapsedCategories: [],
    recentTargets: [],
    kubeconfigFolder: null,
    clusters: [],
    debugImages: [],
    links: [],
    terminalApp: null,
    checkForUpdates: false,
  })
  // The input is not rewritten.
  expect(original).toEqual(before)
})

it("the step to 0.6.0 passes malformed tabs through so the later check rejects them with a location", () => {
  const step = SCHEMA_MIGRATIONS.find((s) => s.to === "0.6.0")
  expect(step?.migrate({ tabs: "none" }).tabs).toBe("none")
  expect(step?.migrate({ tabs: ["tab", { target: "dev" }] }).tabs).toEqual([
    "tab",
    { target: "dev", search: null, view: "list" },
  ])
})
