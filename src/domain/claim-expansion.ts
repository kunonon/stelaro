// Expansion of PersistentVolumeClaim. Whether it can be expanded, the change to request, and the
// stages after requesting.
import type { ObjectChange, ResultLine } from "@/domain/change"
import { list, record, text } from "@/domain/json"
import { isSameQuantity, parseQuantity } from "@/domain/quantity"
import type { Check } from "@/domain/references"
import { type Claim, claimOf } from "@/domain/storage"

export type ExpansionStage =
  // Nothing is in progress.
  | "none"
  // A larger capacity than the current one has been requested, but nothing is reported.
  | "requested"
  | "controller"
  // The volume has grown, and the file system does not grow until a Pod uses it.
  | "waiting-for-pod"
  | "node"
  | "failed"
  // An unknown value is reported.
  | "unknown"

export interface Expansion {
  stage: ExpansionStage
  text: string
  // The reported failure or in-between status. Empty if none.
  message: string
}

// The failure names are …Failed in field descriptions and …Infeasible in constant values, so both
// are accepted.
const STAGES: [RegExp, ExpansionStage][] = [
  [/^(Controller|Node)Resize(Failed|Infeasible)$/, "failed"],
  [/^ControllerResizeInProgress$/, "controller"],
  [/^NodeResizePending$/, "waiting-for-pod"],
  [/^NodeResizeInProgress$/, "node"],
]

// Looks at the new field (allocatedResourceStatuses) first, and otherwise decides by the old form
// with only Condition.
export function expansionOf(object: unknown): Expansion {
  const claim = claimOf(object)
  const status = record(record(object).status)
  // Which capacity the stage reports on. Changing the request does not change status immediately,
  // so if it differs from the current request it is regarded as the previous request's report and
  // treated as nothing reported yet.
  const allocated = text(record(status.allocatedResources).storage)
  if (allocated && !isSameQuantity(allocated, claim.requested))
    return unreported(claim)
  const reported = text(record(status.allocatedResourceStatuses).storage)
  const on = (type: string) =>
    list(status.conditions)
      .map(record)
      .find((entry) => entry.type === type && entry.status === "True")
  const error = on("ControllerResizeError") ?? on("NodeResizeError")
  const waiting = on("FileSystemResizePending")
  const resizing = on("Resizing")
  const stage = reported
    ? (STAGES.find(([name]) => name.test(reported))?.[1] ?? "unknown")
    : error
      ? "failed"
      : waiting
        ? "waiting-for-pod"
        : resizing
          ? "controller"
          : unreported(claim).stage
  const message = text((error ?? waiting ?? resizing)?.message).trim()
  return { stage, text: stageText(stage, claim, reported), message }
}

function unreported(claim: Claim): Expansion {
  const stage = isLarger(claim.requested, claim.capacity) ? "requested" : "none"
  return { stage, text: stageText(stage, claim, ""), message: "" }
}

// The mark of a failure reported in the old form with only Condition (type and time it became so).
// Empty if none.
function failureMark(object: unknown): string {
  const status = record(record(object).status)
  if (record(status.allocatedResourceStatuses).storage) return ""
  return list(status.conditions)
    .map(record)
    .filter(
      ({ type, status }) =>
        (type === "ControllerResizeError" || type === "NodeResizeError") &&
        status === "True",
    )
    .map(({ type, lastTransitionTime }) => `${type}/${lastTransitionTime}`)
    .join()
}

// The mark that triggers re-reading the list of Pods using it. Changes when the state or expansion
// stage advances.
export function claimStage(object: unknown): string {
  const { phase, deleting, selectedNode } = claimOf(object)
  return [phase, deleting, selectedNode, expansionOf(object).stage].join("/")
}

const isLarger = (a: string, b: string) => {
  const left = parseQuantity(a)
  const right = parseQuantity(b)
  return left !== null && right !== null && left > right
}

function stageText(
  stage: ExpansionStage,
  { requested, capacity }: Claim,
  reported: string,
): string {
  switch (stage) {
    case "none":
      return ""
    case "requested":
      return `Asked for ${requested}. No progress has been reported yet.`
    case "controller":
      return `Expanding the volume to ${requested}`
    case "waiting-for-pod":
      return "The volume was expanded. The file system grows when a Pod uses this claim."
    case "node":
      return `Expanding the file system to ${requested}`
    case "failed":
      return `Could not expand to ${requested}. You can ask for a smaller size that is still larger than ${capacity}, if this cluster version allows it.`
    case "unknown":
      return `Expanding to ${requested}: ${reported}`
  }
}

// The line watched after sending. to is the requested capacity, noPods is whether it was confirmed
// after sending that no Pod uses it.
// before is the body read before sending. Compared so that, in the old form without capacity, a
// failure from before is not mistaken for the current request's failure.
export function expansionLine(
  object: unknown,
  to: string,
  noPods: boolean,
  before: unknown = null,
): ResultLine {
  const claim = claimOf(object)
  const mark = failureMark(object)
  const old = mark !== "" && mark === failureMark(before)
  const { stage, text, message } = old ? unreported(claim) : expansionOf(object)
  const line = (tone: ResultLine["tone"], text: string): ResultLine => ({
    tone,
    text,
    ...(message && { detail: message }),
  })
  if (claim.deleting) return line("note", "This claim is being deleted")
  if (!isSameQuantity(claim.requested, to))
    return line(
      "note",
      `The requested size is now ${claim.requested}, not ${to}`,
    )
  switch (stage) {
    case "none":
      return { tone: "done", text: `Expanded to ${claim.capacity}` }
    case "failed":
      return line("failed", text)
    case "waiting-for-pod":
      return noPods
        ? line("note", `${text} No Pod uses it now.`)
        : line("progress", text)
    default:
      return line("progress", text)
  }
}

// The reason the typed capacity cannot be requested. null if it can.
// If larger than the current capacity, it may be smaller than the current request (re-requesting an
// unfinished expansion with a smaller value).
export function sizeProblem(typed: string, claim: Claim): string | null {
  const size = parseQuantity(typed)
  if (size === null || size <= 0) return "Enter a size, such as 20Gi."
  if (!isLarger(typed, claim.capacity))
    return `This volume already has ${claim.capacity}. Enter a larger size.`
  if (isSameQuantity(typed, claim.requested))
    return `This claim already asks for ${claim.requested}. Enter a different size.`
  return null
}

// from is the text of the request read before asking. If changed, the API server rejects.
export function expandChange(from: string, to: string): ObjectChange {
  const path = "/spec/resources/requests/storage"
  return {
    patch: { type: "json", body: [{ op: "replace", path, value: to }] },
    expect: [{ pointer: path, value: from }],
  }
}

// The reason it is known not to be expandable. Returns null when unreadable, and the caveat goes
// into the question (expandNotes).
export function expandBlocker(
  claim: Claim,
  storageClass: Check,
): string | null {
  if (claim.deleting) return "This claim is being deleted"
  if (claim.phase !== "Bound" || !claim.capacity)
    return "This claim is not bound to a volume yet"
  if (!claim.storageClass)
    return "This claim has no StorageClass, so it can't be expanded"
  return storageClass.state === "found" &&
    record(storageClass.object).allowVolumeExpansion !== true
    ? `StorageClass ${claim.storageClass} does not allow expansion`
    : null
}

// The caveats of the expansion question. template is the sentence about the StatefulSet template
// that created the claim, or empty if there is nothing to say about it.
export const expandNotes = (
  claim: Claim,
  storageClass: Check,
  template: string,
): string[] => [
  "A volume can't be made smaller after it grows.",
  ...(storageClass.state === "found"
    ? []
    : storageClass.state === "missing"
      ? [
          `StorageClass ${claim.storageClass} no longer exists, so the cluster may reject this.`,
        ]
      : [
          `Could not check whether StorageClass ${claim.storageClass} allows expansion.`,
        ]),
  ...(template ? [template] : []),
]
