import { plural } from "@/domain/plural"

// One forecast of what saving will cause.
export interface Forecast {
  id: string
  // Order: may be reverted, deleted, traffic changes, recreated, counts change, times.
  group: "reverts" | "removes" | "traffic" | "recreates" | "counts" | "times"
  // warning is something that can stop things, effect is something that happens, note is something
  // that does not happen or cannot be decided.
  tone: "warning" | "effect" | "note"
  // A short sentence with only the conclusion. The UI adds the word Warning.
  text: string
  // Evidence. Only field names are written, not the changed values (so that environment variable
  // values do not appear in another place).
  details: string[]
  // Still reading, and text says what is being read.
  reading?: true
}

// What saving changes. Every forecast is decided from this alone.
export interface ManifestChange {
  // The loaded version.
  before: unknown
  // The value of the body the user wrote (the value to send).
  edited: unknown
  // The form after saving. In the confirmation screen, the value returned by the API server; while
  // editing, the value of the written body.
  after: unknown
  // Whether after is the value returned by the API server. If not, default filling and webhook
  // changes are not included.
  checked: boolean
}

// unchanged means no field changes on save, invalid means the body has errors and cannot be read.
export type ForecastInput = ManifestChange | "unchanged" | "invalid"

export type ManifestForecasts =
  | { state: "unchanged" | "invalid" }
  | { state: "ready"; items: Forecast[] }

const GROUPS: Forecast["group"][] = [
  "reverts",
  "removes",
  "traffic",
  "recreates",
  "counts",
  "times",
]

export function sortForecasts(items: Forecast[]): Forecast[] {
  const order = (item: Forecast) => GROUPS.indexOf(item.group)
  return [...items].sort((a, b) => order(a) - order(b))
}

// The sentence for the closed row. The contents are not shown until it is opened.
export function forecastSummary(
  forecasts: ManifestForecasts,
  verb: "save" | "create" = "save",
): string {
  if (forecasts.state !== "ready")
    return forecasts.state === "unchanged"
      ? `If you ${verb}: no changes`
      : `If you ${verb}: fix the errors to see the effects`
  const total = (tone: Forecast["tone"]) =>
    forecasts.items.filter((item) => item.tone === tone).length
  const counts = [
    [total("effect"), "effect"] as const,
    [total("warning"), "warning"] as const,
    [total("note"), "note"] as const,
  ].flatMap(([count, label]) => (count === 0 ? [] : [plural(count, label)]))
  return `If you ${verb}: ${counts.length === 0 ? "nothing to report" : counts.join(", ")}`
}

// Fields that saving does not apply or that the API server decides. The forecast does not count
// them as changes.
const SERVER_FIELDS = new Set([
  "resourceVersion",
  "generation",
  "managedFields",
  "uid",
  "creationTimestamp",
  "deletionTimestamp",
  "deletionGracePeriodSeconds",
  "selfLink",
])
export const isServerField = (path: readonly unknown[]) =>
  path[0] === "status" ||
  (path[0] === "metadata" && SERVER_FIELDS.has(String(path[1])))
