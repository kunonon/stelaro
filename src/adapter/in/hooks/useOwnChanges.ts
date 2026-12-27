import { use, useMemo } from "react"
import type { KeyedLogLine } from "@/adapter/in/hooks/log-follow"
import { OwnChangesContext } from "@/adapter/in/hooks/operations-context"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { record, text } from "@/domain/json"
import type { EventWindow } from "@/domain/log-events"
import type { LogSource, LogWorkload } from "@/domain/log-sources"
import { type OwnSubject, ownChangeLines } from "@/domain/own-changes"
import { controllerOf } from "@/domain/owners"
import { REPLICA_SET_KIND, resourceRefOf } from "@/domain/resource"

const NO_LINES: readonly KeyedLogLine[] = []

// Changes from this app, interleaved in the logs. Built from the records (Operation Log); sends no
// requests. Applied to the open resource, its owner, the workloads followed together and the Pods
// the read lines came from.
export function useOwnChanges(
  {
    connectionId,
    target,
    object,
    kinds,
  }: Pick<DetailContext, "connectionId" | "target" | "object" | "kinds">,
  {
    on,
    sources,
    windowOf,
    group,
    added,
  }: {
    on: boolean
    // Targets being followed (or that have been followed).
    sources: readonly LogSource[]
    // Range in which the target's lines were read. null if nothing was read.
    windowOf: (source: LogSource) => EventWindow | null
    // Log group of the open resource.
    group: string
    added: readonly LogWorkload[]
  },
): readonly KeyedLogLine[] {
  const { changes } = use(OwnChangesContext)
  const subjects = useMemo<OwnSubject[]>(() => {
    const { namespace } = target
    const subject = (kind: string, name: string, group?: string) => {
      const found = kinds.find(
        (at) => at.kind === kind && (group === undefined || at.group === group),
      )
      return found
        ? [
            {
              group: found.group,
              resource: found.plural,
              label: `${kind} ${name}`,
              namespace,
              name,
            },
          ]
        : []
    }
    const owner = controllerOf(object)
    const parent =
      owner &&
      resourceRefOf(kinds, {
        group: owner.group,
        kind: owner.kind,
        namespace,
        name: owner.name,
      })
    // The name of a Deployment's ReplicaSet is the Deployment name plus the template hash.
    const hash = text(
      record(record(record(object).metadata).labels)["pod-template-hash"],
    )
    const suffix = `-${hash}`
    return [
      {
        group: target.kind.group,
        resource: target.kind.plural,
        label: "",
        namespace,
        name: target.name,
      },
      ...(owner && parent ? subject(owner.kind, owner.name, owner.group) : []),
      ...(owner?.kind === REPLICA_SET_KIND.kind &&
      owner.group === REPLICA_SET_KIND.group &&
      hash &&
      owner.name.endsWith(suffix)
        ? subject("Deployment", owner.name.slice(0, -suffix.length), "apps")
        : []),
      ...added.flatMap((workload) =>
        subject(workload.kind, workload.name).map((found) => ({
          ...found,
          namespace: workload.namespace,
        })),
      ),
    ]
  }, [target, object, kinds, added])
  // Keeps the same order if the targets and ranges are the same (so that log lines are not
  // reordered).
  const wanted = on
    ? JSON.stringify(sources.map((source) => [source, windowOf(source)]))
    : ""
  // biome-ignore lint/correctness/useExhaustiveDependencies: targets and ranges are gathered into wanted
  return useMemo(() => {
    if (!on || changes.length === 0) return NO_LINES
    const lines = ownChangeLines(changes, {
      connectionId,
      subjects,
      sources,
      windowOf,
      group,
    })
    return lines.length === 0 ? NO_LINES : lines
  }, [on, changes, connectionId, subjects, group, wanted])
}
