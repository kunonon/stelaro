// Among the Logs values, those built the same way in the detail pane and the bottom panel

import type { KeptRange, KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import type { AddedPods } from "@/adapter/in/hooks/useLogWorkloads"
import {
  isCovered,
  joined,
  type LogGroup,
  type LogSource,
  type LogWorkload,
  logGroup,
} from "@/domain/log-sources"

// The form of names prefixed to lines. Those that would be identical are not added.
export interface LogNaming {
  withWorkload: boolean
  withPod: boolean
  withContainer: boolean
  // Names per workload key
  labels: ReadonlyMap<string, string>
}

export const logNameOf =
  ({ withWorkload, withPod, withContainer, labels }: LogNaming) =>
  (source: LogSource): string =>
    [
      withPod
        ? `${withWorkload ? `${labels.get(source.group) ?? source.group}/` : ""}${source.pod}`
        : null,
      withContainer ? source.container : null,
    ]
      .filter(Boolean)
      .join(" ") || source.pod

// The text of the field choosing whether to add names: "Pod names", "Pod and container names". null
// if nothing is added.
export function namesLabel({
  withWorkload,
  withPod,
  withContainer,
}: LogNaming): string | null {
  if (!withPod && !withContainer) return null
  const text = joined([
    ...(withWorkload ? ["workload"] : []),
    ...(withPod ? ["pod"] : []),
    ...(withContainer ? ["container"] : []),
  ])
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} names`
}

// Targets of the workloads followed together. taken is the pairs already put in earlier groups.
export const addedGroups = (
  added: readonly LogWorkload[],
  found: ReadonlyMap<string, AddedPods>,
  labels: ReadonlyMap<string, string>,
  previous: boolean,
  taken: Set<string>,
): LogGroup[] =>
  added.map(({ key, name, container }) => {
    const known = found.get(key)
    return logGroup({
      key,
      label: labels.get(key) ?? name,
      pods: known?.pods ?? [],
      containers: container === null ? null : [container],
      previous,
      truncated: known?.truncated ?? false,
      taken,
    })
  })

// Ranges per workload when workloads were added. The first is the open resource. Empty if none
// added.
export const workloadRanges = (
  groups: readonly LogGroup[],
  {
    added,
    found,
    namespace,
    kept,
    written,
    brief,
  }: {
    added: readonly LogWorkload[]
    found: ReadonlyMap<string, AddedPods>
    // The namespace of the open resource
    namespace: string | null
    kept: readonly KeptRange[]
    written: readonly KeyedLogLine[]
    brief: (reason: string) => string
  },
) =>
  added.length === 0
    ? []
    : groups.map((group) => {
        const { key, label } = group
        const range = kept.find(({ group }) => group === key)
        const workload = added.find((candidate) => candidate.key === key)
        return {
          key,
          label,
          namespace:
            workload && workload.namespace !== namespace
              ? workload.namespace
              : null,
          lines: range
            ? range.lines
            : written.filter(({ source }) => source.group === key).length,
          oldest: range?.oldest ?? null,
          dropped: range?.dropped ?? false,
          error: workload ? brief(found.get(key)?.error ?? "") : "",
          covered: isCovered(group),
        }
      })
