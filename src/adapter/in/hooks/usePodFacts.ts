import { useMemo } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { containerFactsOf } from "@/domain/container-facts"
import { pullTimesOf, startupOf, startupSummary } from "@/domain/pod-startup"
import { isSameKind, POD_KIND } from "@/domain/resource"

// Time from a Pod's creation until Ready. Decided only from the loaded object and events; sends no
// requests.
export function useStartup({
  object,
  events,
  readAt,
  target: { kind },
}: DetailContext) {
  return useMemo(() => {
    const startup = isSameKind(kind, POD_KIND) ? startupOf(object) : null
    if (!startup) return null
    // It is not re-read automatically, so elapsed time is counted up to the time of reading. Even
    // if the machine clock is behind the API server, it is not set earlier than the recorded times.
    const asOf = Math.max(
      readAt ?? 0,
      startup.created,
      ...startup.stages.flatMap(({ from, to }) => [from ?? 0, to ?? 0]),
    )
    return {
      ...startup,
      asOf,
      summary: startupSummary(startup, asOf),
      pulls: pullTimesOf(events),
      refresh: undefined,
    }
  }, [kind, object, events, readAt])
}

// Items added inside an opened container row. Returned for Pods and kinds with a template.
export function useContainerFacts({ object }: DetailContext) {
  return useMemo(
    () => ({ facts: containerFactsOf(object), refresh: undefined }),
    [object],
  )
}
