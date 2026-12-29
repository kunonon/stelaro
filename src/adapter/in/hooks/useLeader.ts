import { useEffect, useMemo, useRef } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { errorMessage } from "@/domain/error-text"
import { record, text } from "@/domain/json"
import {
  LEADER_LEASE_FIELDS,
  type Leader,
  leaderLine,
  leadersOf,
} from "@/domain/leader"
import { LEASE_KIND, type ResourceTable } from "@/domain/resource"
import { rolloutKindOf } from "@/domain/rollout"

// Range of intervals (milliseconds) for checking across two reads whether renewal continues.
// client-go renews every 2 seconds by default, so it has advanced after 10 seconds. Too short and
// it may be before a renewal; too long and a stop in between goes unnoticed.
const COMPARE_MIN_MS = 9_000
const COMPARE_MAX_MS = 60_000

const renewTimesOf = (table: ResourceTable) =>
  new Map(
    table.rows.map((row) => [
      row.name,
      text(record(record(row.object).spec).renewTime),
    ]),
  )

// Connections refused Leases. Nothing is shown in the UI when refused, and re-reading changes
// nothing, so this is remembered even when Refresh in another section empties refusals (so as not
// to pile failures into the Operation Log). There is one refusals key per cluster tab.
const refusedLeases = new WeakMap<object, { key: string; error: string }>()

export interface LeaderSection {
  leaders: Leader[]
  // Value of Leader in Details.
  lines: string[]
  // Reason the Lease could not be read. Empty when there is no permission (403).
  error: string
  refresh: () => void
}

// The leader among the Pods under it. Reads the Leases of the same namespace when the overview or
// Logs is shown and on Refresh. Only when a Lease held by one of those Pods exists, reads once more
// 10 seconds later to see whether renewal continues. On a connection without permission (403),
// gives up after one refusal and shows nothing (the view role does not include Leases). If it
// cannot be read for another reason, puts it in error. null for kinds it does not apply to. When no
// Lease is associated, lines is empty and Refresh can re-read.
export function useLeader({
  api,
  connectionId,
  target: { namespace, name },
  object,
  podTable,
  tab,
  visible,
  reconnects,
  refusals,
  brief,
}: DetailContext): LeaderSection | null {
  const kind = rolloutKindOf(object)
  const wanted =
    (kind === "Deployment" || kind === "StatefulSet") && namespace !== null
  const pods = useMemo(
    () => new Set((podTable?.rows ?? []).map((row) => row.name)),
    [podTable],
  )
  // The renewTime from the earlier read, used for comparison.
  const slot = `${connectionId}/${namespace}/${name}`
  const first = useRef<{
    slot: string
    at: number
    times: Map<string, string>
  } | null>(null)
  const paused = useRefreshMode() === "paused"
  const active = visible && (tab === "overview" || tab === "logs")
  const refusalKey = `${reconnects} list leases`
  const read = useRead<{
    table: ResourceTable
    before: Map<string, string> | null
  }>(
    wanted
      ? async () => {
          const refused = {
            kind: "refused",
            code: 403,
            retryable: false,
          } as const
          const known = refusedLeases.get(refusals)
          if (known?.key === refusalKey)
            return { ...refused, error: known.error }
          const outcome = await api
            .readObjects(connectionId, LEASE_KIND, {
              namespace: namespace ?? undefined,
              fields: LEADER_LEASE_FIELDS,
            })
            .catch((cause) => ({
              ...refused,
              code: null,
              error: errorMessage(cause),
            }))
          if (outcome.kind === "refused") {
            if (outcome.code === 403)
              refusedLeases.set(refusals, {
                key: refusalKey,
                error: outcome.error,
              })
            return outcome
          }
          const now = Date.now()
          const before = first.current
          const age = before?.slot === slot ? now - before.at : null
          const comparable =
            before !== null &&
            age !== null &&
            age >= COMPARE_MIN_MS &&
            age <= COMPARE_MAX_MS
          // If the interval is too short, keeps the earlier read and compares again after 10
          // seconds.
          if (age === null || age >= COMPARE_MIN_MS)
            first.current = {
              slot,
              at: now,
              times: renewTimesOf(outcome.table),
            }
          return { ...outcome, before: comparable ? before.times : null }
        }
      : null,
    {
      key: slot,
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  const { value, readAt, refresh } = read
  const leaders = useMemo(
    () => (value ? leadersOf(value.table, pods) : []),
    [value, pods],
  )
  // If there is nothing to compare with yet, reads just once more after an interval.
  const compares =
    active && !paused && leaders.length > 0 && value?.before === null
  useEffect(() => {
    if (!compares || readAt === null) return
    const timer = setTimeout(refresh, readAt + 10_000 - Date.now())
    return () => clearTimeout(timer)
  }, [compares, readAt, refresh])
  // Re-reads every time Logs is opened. It may have changed while the overview was being viewed.
  const lastRead = useRef(readAt)
  useEffect(() => {
    lastRead.current = readAt
  }, [readAt])
  const inLogs = tab === "logs"
  useEffect(() => {
    const at = lastRead.current
    if (inLogs && !paused && at !== null && Date.now() - at >= COMPARE_MIN_MS)
      refresh()
  }, [inLogs, paused, refresh])

  const error = read.code === 403 ? "" : brief(read.error)
  return useMemo(
    () =>
      wanted
        ? {
            leaders,
            error,
            lines: leaders.map((leader) =>
              leaderLine(leader, value?.before?.get(leader.lease) ?? null),
            ),
            refresh,
          }
        : null,
    [wanted, value, leaders, error, refresh],
  )
}
