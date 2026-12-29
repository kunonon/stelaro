import { useState } from "react"
import type { DetailLogs } from "@/adapter/in/hooks/useDetailLogs"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useWorkloadChoices } from "@/adapter/in/hooks/useLogWorkloads"
import {
  logContainerNames,
  MAX_ADDED_WORKLOADS,
  workloadKey,
} from "@/domain/log-sources"
import { isSameKind, POD_KIND } from "@/domain/resource"

// Screen for choosing workloads to follow together in Logs. A choice takes effect immediately, so
// there is nothing to ask before leaving.
export function useLogWorkloadsWork(
  { api, connectionId, target, tab, brief }: DetailContext,
  { others }: DetailLogs,
  open: boolean,
) {
  const [namespace, setNamespace] = useState(target.namespace ?? "")
  const { namespaces, namespacesError, choices, loading } = useWorkloadChoices(
    api,
    connectionId,
    namespace,
    open,
    brief,
  )
  if (tab !== "logs" || isSameKind(target.kind, POD_KIND)) return null
  const own = workloadKey(target.kind.kind, target.namespace ?? "", target.name)
  return {
    title: "Add workloads to the logs",
    dirty: false,
    discard: () => {},
    max: MAX_ADDED_WORKLOADS,
    added: others.added.map((workload) => {
      const found = others.found.get(workload.key)
      return {
        ...workload,
        // Containers injected into the Pods under it can also be chosen. Until they are read, those
        // of the template.
        containers: logContainerNames(workload.template, found?.pods ?? [])
          .names,
        error: brief(found?.error ?? ""),
      }
    }),
    namespace,
    namespaces,
    namespacesError: brief(namespacesError),
    onNamespaceChange: setNamespace,
    // The open resource and those already added are not listed.
    workloads:
      choices?.workloads.filter(
        ({ key }) =>
          key !== own && !others.added.some((workload) => workload.key === key),
      ) ?? null,
    loading,
    failures: choices?.failures ?? [],
    limits: choices?.limits ?? [],
    onAdd: others.add,
    onRemove: others.remove,
    onContainerChange: others.chooseContainer,
  }
}

export type LogWorkloadsWorkValue = NonNullable<
  ReturnType<typeof useLogWorkloadsWork>
>
