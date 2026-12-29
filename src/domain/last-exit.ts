// The "Last exit" and "Images" columns of the Pod list, lastexit: and images: in search, and the
// Pods table of workloads. Reads how the previous run of a container (lastState in status) ended,
// and the container image.
import {
  DEBUG_CONTAINERS_COLUMN,
  debugContainersOf,
  debugContainersText,
} from "@/domain/debug-containers"
import { list, record, text } from "@/domain/json"
import { runTimesOf } from "@/domain/overview"
import {
  isSameKind,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"

export const LAST_EXIT_COLUMN = "Last exit"

export interface LastExit {
  container: string
  // OOMKilled, Error and so on. "Exit code 137" if there is no reason.
  reason: string
  // The exit code. Null if none.
  exitCode: number | null
  // Empty if unreadable.
  finishedAt: string
}

// Of the containers with a previous run, the one that ended most recently. Null if there is no
// previous run. With current, when the container is currently ended (before being recreated, or a
// Pod that does not recreate), reads how the current run ended rather than the previous one.
export function lastExitOf(
  pod: unknown,
  { current = false } = {},
): LastExit | null {
  const status = record(record(pod).status)
  let latest: LastExit | null = null
  const inits = list(status.initContainerStatuses)
  for (const entry of [...inits, ...list(status.containerStatuses)]) {
    const { name, state, lastState } = record(entry)
    const now = record(record(state).terminated)
    // It is normal for init containers to stay successfully finished, so they are not read.
    const ended =
      current &&
      now.exitCode !== undefined &&
      !(now.exitCode === 0 && inits.includes(entry))
        ? now
        : record(record(lastState).terminated)
    const exitCode = typeof ended.exitCode === "number" ? ended.exitCode : null
    const reason =
      text(ended.reason) || (exitCode === null ? "" : `Exit code ${exitCode}`)
    if (!reason) continue
    const { finishedAt } = runTimesOf(ended)
    if (!latest || finishedAt > latest.finishedAt)
      latest = { container: text(name), reason, exitCode, finishedAt }
  }
  return latest
}

// The column and search use the same sentence. The UI appends the elapsed time.
export const lastExitText = ({ reason, container }: LastExit) =>
  `${reason} (${container})`

// The column of container images, which the Pod table lacks. Named the same as the -o wide column
// of Deployment and others.
export const IMAGES_COLUMN = "Images"

// Images of containers and init containers, without duplicates.
export function imagesOf(pod: unknown): string[] {
  const spec = record(record(pod).spec)
  return [
    ...new Set(
      [...list(spec.containers), ...list(spec.initContainers)]
        .map((container) => text(record(container).image))
        .filter((image) => image !== ""),
    ),
  ]
}

const debugStatesOf = (row: ResourceRow): string[] => [
  ...new Set(debugContainersOf(row.object).map(({ state }) => state)),
]

// Of the columns the UI adds to lists, the names of those that are also search conditions.
export const DERIVED_COLUMNS: readonly string[] = [
  LAST_EXIT_COLUMN,
  IMAGES_COLUMN,
  DEBUG_CONTAINERS_COLUMN,
]

// The values of the added columns that rows of that kind have. values are those field search
// compares (matching by reason alone or by the column sentence). text is the sentence shown in
// all-kinds search results. suggested is the value offered as a search suggestion.
export function derivedColumns(kind: ResourceKind) {
  if (!isSameKind(kind, POD_KIND)) return []
  return [
    {
      name: LAST_EXIT_COLUMN,
      values: (row: ResourceRow): string[] => {
        const found = lastExitOf(row.object)
        return found ? [found.reason, lastExitText(found)] : [""]
      },
      text: (row: ResourceRow) => {
        const found = lastExitOf(row.object)
        return found ? lastExitText(found) : ""
      },
      // Writing the container name too would make too many suggestions.
      suggested: (row: ResourceRow) => {
        const found = lastExitOf(row.object)
        return found ? [found.reason] : []
      },
    },
    {
      name: IMAGES_COLUMN,
      values: (row: ResourceRow) => imagesOf(row.object),
      text: (row: ResourceRow) => imagesOf(row.object).join(", "),
      suggested: (row: ResourceRow) => imagesOf(row.object),
    },
    {
      name: DEBUG_CONTAINERS_COLUMN,
      // The column sentence is not compared. "none running" would match running.
      values: (row: ResourceRow) => debugStatesOf(row),
      text: (row: ResourceRow) =>
        debugContainersText(debugContainersOf(row.object)),
      suggested: (row: ResourceRow) => debugStatesOf(row),
    },
  ]
}
