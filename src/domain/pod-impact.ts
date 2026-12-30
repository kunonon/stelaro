import {
  type FieldChange,
  type FieldPath,
  fieldChanges,
} from "@/domain/field-changes"
import {
  type Forecast,
  isServerField,
  type ManifestChange,
} from "@/domain/forecast"
import { isRecord, record } from "@/domain/json"
import { ordinalRange } from "@/domain/ordinals"
import { plural } from "@/domain/plural"
import { isSameQuantity } from "@/domain/quantity"
import { isObserved, rolloutCounts } from "@/domain/rollout"
import { sentence } from "@/domain/sentence"

// The forecast of whether saving replaces Pods and how many may be unavailable at once. Wrongly
// showing "no restart" is worse than no forecast. It is stated only when the changes are all to
// fields verified not to touch Pods; unlisted fields are "cannot be determined".

type Kind = "Deployment" | "StatefulSet" | "DaemonSet"

// That there may be no available Pod at all during replacement.
export const ALL_UNAVAILABLE = "All pods may be unavailable at the same time."

const KINDS: readonly string[] = ["Deployment", "StatefulSet", "DaemonSet"]

// Whether it is a kind that replaces Pods in order by an update strategy (the 3 in apps/v1). Other
// kinds, like Job parallelism, change differently and are not handled.
export function hasPodImpact(object: unknown): boolean {
  const { apiVersion, kind } = record(object)
  return apiVersion === "apps/v1" && KINDS.includes(String(kind))
}

// spec fields that do not touch Pods for any kind.
const SAFE_SPEC: Record<Kind, readonly string[]> = {
  Deployment: [
    "revisionHistoryLimit",
    "minReadySeconds",
    "progressDeadlineSeconds",
  ],
  StatefulSet: ["revisionHistoryLimit", "minReadySeconds"],
  DaemonSet: ["revisionHistoryLimit", "minReadySeconds"],
}
// spec fields that do not touch Pods if the previous update has finished. If not, a stopped
// replacement may advance.
const ROLLOUT_SPEC: Record<Kind, readonly string[]> = {
  Deployment: ["strategy", "paused"],
  StatefulSet: ["updateStrategy"],
  DaemonSet: ["updateStrategy"],
}

// Null for kinds it does not apply to.
export function podImpact(change: ManifestChange): Forecast[] | null {
  if (!hasPodImpact(change.before)) return null
  const kind = record(change.before).kind as Kind
  const before = record(record(change.before).spec)
  const after = record(record(change.after).spec)
  const changes = fieldChanges(change.before, change.after).filter(
    ({ path }) => !isServerField(path),
  )
  const template = templateChanges(changes.filter(isTemplate), change.checked)
  const inSpec = (names: readonly string[]) => (item: FieldChange) =>
    item.path[0] === "spec" && names.includes(String(item.path[1]))
  const isRollout = inSpec(ROLLOUT_SPEC[kind])
  const isSafe = inSpec(SAFE_SPEC[kind])
  const isReplicas = inSpec(kind === "DaemonSet" ? [] : ["replicas"])
  const isMetadata = ({ path }: FieldChange) =>
    path[0] === "metadata" &&
    ["labels", "annotations"].includes(String(path[1]))
  const rollout = changes.some(isRollout)
  const unknown = changes.filter(
    (item) =>
      !isTemplate(item) &&
      !isRollout(item) &&
      !isSafe(item) &&
      !isReplicas(item) &&
      !isMetadata(item),
  )

  const from =
    kind === "DaemonSet" ? scheduled(change.before) : replicaCount(before)
  const to = kind === "DaemonSet" ? from : replicaCount(after)
  const scale =
    from === null || to === null || from === to
      ? null
      : {
          from,
          to,
          // In the value the API server returns it looks like the default 1, so it is decided from
          // the written body.
          removed:
            before.replicas != null &&
            record(record(change.edited).spec).replicas == null,
        }
  const state = rolloutState(kind, change.before)
  const plan =
    from === null || to === null ? null : planOf(kind, after, from, to)
  // partition is a position in the sequence, so sentences convert it to Pod numbers.
  const lowest = ordinalRange(change.after).start + (plan?.partition ?? 0)
  const basis = (...reasons: string[]) => [
    ...fieldList(changes),
    ...reasons,
    ...(change.checked
      ? []
      : [
          "Based on your edits. Admission webhooks and controllers can change the result.",
        ]),
  ]
  const recreates = (
    tone: Forecast["tone"],
    text: string,
    ...reasons: string[]
  ): Forecast => ({
    id: "pods",
    group: "recreates",
    tone,
    text,
    details: basis(...reasons),
  })
  const scaled = scale ? [scaleForecast(scale, basis)] : []
  const cannotTell = (...reasons: string[]) => [
    recreates("note", "Can't tell if this restarts pods", ...reasons),
    ...scaled,
  ]

  if (kind !== "DaemonSet" && (from === null || to === null))
    return cannotTell("spec.replicas must be a whole number, 0 or more.")
  const restarts = template.changed || rollout
  if (!template.changed && (template.unclear.length > 0 || unknown.length > 0))
    return cannotTell(
      ...template.unclear.map(
        ({ label }) =>
          `${label}: the API server may fill in the value that was there before.`,
      ),
      ...unknown.map(
        ({ label }) => `${label}: the effect on pods is not known.`,
      ),
    )
  if (!restarts)
    return scale ? scaled : [recreates("note", "Does not restart pods")]

  // From here on, the template or how the update proceeds changes.
  if (kind === "Deployment" && after.paused === true) {
    return template.changed || !state.upToDate
      ? [
          recreates(
            "effect",
            "Pods keep the old version until you resume the Deployment",
          ),
          ...scaled,
        ]
      : scale
        ? scaled
        : [
            recreates(
              "note",
              "Does not restart pods",
              "The Deployment is paused.",
            ),
          ]
  }
  if (plan === null)
    return cannotTell(
      kind === "DaemonSet" && from === null
        ? "The status does not say how many nodes should run the pod."
        : "The update strategy could not be read.",
    )
  if (plan.type === "OnDelete") {
    return template.changed || !state.upToDate
      ? [
          recreates(
            "effect",
            "Pods keep the old version until you delete them (OnDelete)",
          ),
          ...scaled,
        ]
      : scale
        ? scaled
        : [recreates("note", "Does not restart pods", ...plan.reasons)]
  }
  if (template.changed ? !state.finished : !state.upToDate) {
    // When the template changes, updated Pods are replaced too. Otherwise only old Pods are
    // affected.
    const replaces = state.stuck ? "May replace" : "Replaces"
    const who =
      plan.partition > 0 ? `pods with ordinal ${lowest} and above` : "all pods"
    return [
      recreates(
        plan.unavailable >= plan.to && plan.to > 0 ? "warning" : "effect",
        template.changed && plan.replaced > 0 && plan.to > 0
          ? `Rollout not finished. ${replaces} ${who}, including the ones already updated`
          : "Rollout not finished. May replace pods that don't match the template",
        ...state.reasons,
        ...plan.reasons,
        ...(plan.unavailable >= plan.to && plan.to > 0
          ? [ALL_UNAVAILABLE]
          : []),
      ),
      ...scaled,
    ]
  }
  if (!template.changed)
    return scale
      ? scaled
      : [
          recreates(
            "note",
            "Does not restart pods",
            "All pods match the template.",
          ),
        ]
  // When everything disappears, it is shown as a change in count, not a replacement.
  if (scale && (scale.from === 0 || scale.to === 0)) return scaled
  if (plan.replaced === 0)
    return [
      recreates(
        "note",
        "Does not restart pods",
        plan.from === 0
          ? "There are no pods."
          : `No pod has ordinal ${lowest} or above.`,
      ),
      ...scaled,
    ]
  return [
    recreates(
      ...replacement(plan, scale),
      ...plan.reasons,
      ...(kind === "DaemonSet" && changesPlacement(changes)
        ? [
            "The number of nodes may change. The numbers are based on the current pods.",
          ]
        : []),
    ),
  ]
}

// That an HPA may revert the count is put in a separate forecast by autoscaler.ts after reading the
// HPA.
export function scaleForecast(
  scale: { from: number; to: number; removed: boolean },
  basis: (...reasons: string[]) => string[],
): Forecast {
  const { from, to, removed } = scale
  return {
    id: "replicas",
    group: "counts",
    tone: to === 0 || (removed && to < from) ? "warning" : "effect",
    text: `${sentence(scaleText(from, to))}${removed ? " (replicas was removed)" : ""}`,
    details: basis(),
  }
}
const scaleText = (from: number, to: number) =>
  `scales from ${from} to ${plural(to, "pod")}`

// The sentence of how many are replaced and how many may be unavailable at once when the update has
// finished.
function replacement(
  plan: Plan,
  scale: { to: number; removed: boolean } | null,
): [Forecast["tone"], string] {
  const { from, to, replaced, partition, unavailable } = plan
  const scaling = scale
    ? ` and scales to ${scale.to}${scale.removed ? " (replicas was removed)" : ""}`
    : ""
  if (plan.type === "Recreate")
    return [
      "warning",
      `${from === 1 ? "Stops the only pod before starting a new one" : `Stops all ${from} pods before starting new ones`} (Recreate)${scaling}`,
    ]
  const who =
    replaced < from
      ? `Replaces ${replaced} of ${plural(from, "pod")} (partition ${partition})${scaling}`
      : `Replaces ${from === 1 ? "the only pod" : `all ${from} pods`}${scaling}`
  if (unavailable >= to) {
    // Available Pods may drop to 0.
    if (scale) return ["warning", `${who}, up to ${unavailable} unavailable`]
    if (to > 1)
      return ["warning", `All ${to} pods may be unavailable at the same time`]
    // With settings that can start new Pods first, it does not necessarily stop.
    return [
      "warning",
      plan.surge > 0
        ? "The only pod may stop before its replacement is ready"
        : "The only pod stops before its replacement is ready",
    ]
  }
  const replicasRemoved = scale?.removed === true && to < from
  return [
    replicasRemoved ? "warning" : "effect",
    unavailable === 0
      ? `${who}, new ${from === 1 && !scale ? "pod starts" : "pods start"} first`
      : `${who}, up to ${unavailable} unavailable`,
  ]
}

// Names of changed fields. Values are not written.
const SHOWN_FIELDS = 5
export function fieldNames(changes: readonly FieldChange[]): string {
  const labels = changes.map(({ label }) => label)
  const rest = labels.length - SHOWN_FIELDS
  return `${labels.slice(0, SHOWN_FIELDS).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
}
// Empty when only server fields such as status changed.
export const fieldList = (changes: readonly FieldChange[]): string[] =>
  changes.length === 0 ? [] : [`Changed fields: ${fieldNames(changes)}`]

const isTemplate = ({ path }: FieldChange) =>
  path[0] === "spec" && path[1] === "template"

const changesPlacement = (changes: FieldChange[]) =>
  changes.some(
    ({ path }) =>
      path[1] === "template" &&
      path[2] === "spec" &&
      ["nodeSelector", "affinity", "tolerations", "nodeName"].includes(
        String(path[3]),
      ),
  )

// --- Template differences ---

// Whether it is a place for quantities. The same quantity written differently does not replace
// Pods. The same name can appear where keys are free, such as labels, so parent fields are matched
// too.
function isQuantity(path: FieldPath): boolean {
  const [grandparent, parent, key] = path.slice(-3)
  return (
    (grandparent === "resources" &&
      (parent === "limits" || parent === "requests")) ||
    (parent === "emptyDir" && key === "sizeLimit") ||
    (parent === "resourceFieldRef" && key === "divisor")
  )
}
// Maps with free keys. They have no defaults, so a removed key stays removed.
const FREE_MAPS = [
  "labels",
  "annotations",
  "nodeSelector",
  "matchLabels",
  "limits",
  "requests",
]
// Fields where not writing differs from writing false or 0. Adding or removing them replaces Pods.
const POINTERS = [
  "allowPrivilegeEscalation",
  "readOnlyRootFilesystem",
  "runAsNonRoot",
  "privileged",
  "runAsUser",
  "automountServiceAccountToken",
]

// An empty array is the same as a missing field.
const isAbsent = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0)

// A block with no value of substance at all ({}, { limits: {} }).
const isHollow = (value: unknown): boolean =>
  value === null ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.values(value).every(isHollow))

// Whether the template changed. changes passes only the differences inside the template. Before
// checking, edits where API server default filling could restore the original are split into
// unclear. After checking, differences in returned values count as replacement as is.
export function templateChanges(
  changes: FieldChange[],
  checked: boolean,
): { changed: boolean; unclear: FieldChange[] } {
  const found = changes.filter(
    (change) =>
      !(isAbsent(change.before) && isAbsent(change.after)) &&
      !(isQuantity(change.path) && isSameQuantity(change.before, change.after)),
  )
  const unclear = checked ? [] : found.filter(mayBeDefaulted)
  return { changed: found.length > unclear.length, unclear }
}

function mayBeDefaulted({ path, before, after }: FieldChange): boolean {
  const key = path[path.length - 1]
  const parent = String(path[path.length - 2])
  // Array elements, freely keyed maps and fields that distinguish not writing have no defaults.
  if (
    typeof key === "number" ||
    FREE_MAPS.includes(parent) ||
    POINTERS.includes(key)
  )
    return false
  // Removed: a block means replacement. A single value may have been the same as the default.
  if (isAbsent(after)) return isHollow(before) || !isComposite(before)
  // Added, or replaced an empty value.
  if (isAbsent(before))
    return isHollow(after) || after === false || after === 0 || after === ""
  return after === ""
}

const isComposite = (value: unknown) => isRecord(value) || Array.isArray(value)

// --- Replicas and update strategy ---

const numberOr = (value: unknown, fallback: number) =>
  typeof value === "number" ? value : fallback

const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0

// spec.replicas. The default 1 if not written. Null if not an integer of 0 or more.
export const replicaCount = (spec: Record<string, unknown>) => {
  const replicas = spec.replicas ?? 1
  return isCount(replicas) ? replicas : null
}

const scheduled = (object: unknown) => {
  const value = record(record(object).status).desiredNumberScheduled
  return typeof value === "number" ? value : null
}

interface Plan {
  type: "RollingUpdate" | "Recreate" | "OnDelete"
  // The current replicas and those after saving.
  from: number
  to: number
  // Number of Pods replaced.
  replaced: number
  partition: number
  // The maximum number that may be unavailable at once because of the update. Does not include Pods
  // stopped for other reasons.
  unavailable: number
  // Number that can be added first.
  surge: number
  reasons: string[]
}

// Turns a count or percentage ("25%") into a count. Null if neither.
function resolve(
  value: unknown,
  total: number,
  round: (value: number) => number,
): number | null {
  if (typeof value === "number") return isCount(value) ? value : null
  if (typeof value !== "string" || !/^\d+%$/.test(value)) return null
  return round((Number(value.slice(0, -1)) * total) / 100)
}

// How replacement proceeds with the settings after saving. Null for unknown strategies and
// unreadable values.
export function planOf(
  kind: Kind,
  spec: Record<string, unknown>,
  from: number,
  to: number,
): Plan | null {
  const strategy = record(
    kind === "Deployment" ? spec.strategy : spec.updateStrategy,
  )
  const type = strategy.type ?? "RollingUpdate"
  const base = { from, to, replaced: from, partition: 0, surge: 0 }
  const settings = record(strategy.rollingUpdate)
  if (type === "Recreate" && kind === "Deployment")
    return {
      ...base,
      type,
      unavailable: Math.max(from, to),
      reasons: ["Strategy: Recreate"],
    }
  if (type === "OnDelete" && kind !== "Deployment")
    return { ...base, type, unavailable: 0, reasons: ["Strategy: OnDelete"] }
  if (type !== "RollingUpdate") return null

  if (kind === "Deployment") {
    const maxUnavailable = settings.maxUnavailable ?? "25%"
    const maxSurge = settings.maxSurge ?? "25%"
    const down = resolve(maxUnavailable, to, Math.floor)
    const surge = resolve(maxSurge, to, Math.ceil)
    if (down === null || surge === null) return null
    // When both are 0 it would not proceed, so the controller stops one at a time.
    const unavailable = down === 0 && surge === 0 ? 1 : down
    return {
      ...base,
      type,
      surge,
      unavailable: Math.min(unavailable, to),
      reasons: [
        `Strategy: RollingUpdate, maxUnavailable ${maxUnavailable} (${plural(unavailable, "pod")}), maxSurge ${maxSurge} (${plural(surge, "pod")})`,
      ],
    }
  }
  if (kind === "DaemonSet") {
    const maxUnavailable = settings.maxUnavailable ?? 1
    const maxSurge = settings.maxSurge ?? 0
    const down = resolve(maxUnavailable, to, Math.ceil)
    const surge = resolve(maxSurge, to, Math.ceil)
    if (down === null || surge === null) return null
    return {
      ...base,
      type,
      surge,
      unavailable: Math.min(down, to),
      reasons: [
        `Strategy: RollingUpdate, maxUnavailable ${maxUnavailable} (${plural(down, "pod")}), maxSurge ${maxSurge} (${plural(surge, "pod")})`,
      ],
    }
  }
  const partition = settings.partition ?? 0
  if (!isCount(partition)) return null
  // The partition Pods on the low-number side are not replaced (independent of the start number).
  const over = (total: number) => Math.max(0, total - partition)
  const maxUnavailable = settings.maxUnavailable ?? 1
  // The percentage conversion differs between the official documentation (round up of the total)
  // and the controller (round down of the targets, minimum 1). The larger is shown.
  const documented = resolve(maxUnavailable, to, Math.ceil)
  const actual = resolve(maxUnavailable, over(to), Math.floor)
  if (documented === null || actual === null) return null
  const low = Math.min(documented, Math.max(actual, 1))
  const high = Math.max(documented, actual, 1)
  return {
    ...base,
    type,
    replaced: over(from),
    partition,
    unavailable: Math.min(high, over(to)),
    reasons: [
      `Strategy: RollingUpdate, partition ${partition}, maxUnavailable ${maxUnavailable} (${low === high ? plural(high, "pod") : `${low} or ${high} pods, depending on the Kubernetes version`})`,
    ],
  }
}

// Progress of the previous update. Counted as in rollout.ts. If status is missing or behind, it
// errs on the unfinished side. finished means all replacement targets are new. upToDate means all
// Pods match the current template (false if there are Pods held back by partition, or old Pods left
// while paused or under OnDelete). stuck is whether it may not proceed until a broken Pod is
// deleted.
function rolloutState(
  kind: Kind,
  object: unknown,
): {
  finished: boolean
  upToDate: boolean
  stuck: boolean
  reasons: string[]
} {
  const { spec, status } = record(object)
  if (
    typeof record(status).observedGeneration !== "number" ||
    !isObserved(object)
  )
    return {
      finished: false,
      upToDate: false,
      stuck: false,
      reasons: ["The controller has not reported the current version yet."],
    }
  const { desired, updated, target, old } = rolloutCounts(object)
  // The default OrderedReady does not proceed while some Pod is not Ready.
  const stuck =
    kind === "StatefulSet" &&
    record(spec).podManagementPolicy !== "Parallel" &&
    numberOr(record(status).readyReplicas, 0) < desired
  return {
    // If old-revision Pods remain besides those held back by partition, it has not finished even if
    // the count is enough.
    finished: !stuck && updated >= target && (old === 0 || target < desired),
    upToDate: !stuck && updated >= desired && old === 0,
    stuck,
    reasons: [
      `Updated pods: ${updated} of ${desired}`,
      ...(stuck
        ? [
            "Some pods are not ready. With the OrderedReady policy, the update may not continue until you delete the broken pods.",
          ]
        : []),
    ],
  }
}
