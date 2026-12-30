import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { daySeconds } from "@/adapter/in/components/date-time"
import { heldKey, heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  HELM_FIELDS,
  HELM_SELECTOR,
  HELM_STORE_KIND,
  type HelmChart,
  releasesOf,
} from "@/domain/helm-release"
import { plural } from "@/domain/plural"
import { cappedNote, singleNamespaceHint } from "@/domain/read-note"
import type { ClusterApi } from "@/port/cluster-api"

// Number of releases whose chart version is read at once. Each one reads the body of a Secret (up
// to about 1 MB).
const CHART_BATCH = 100

export interface HelmNote {
  id: string
  tone: "failed" | "warning" | "muted"
  text: string
  action?: { label: string; onSelect: () => void }
}

// Chart version of a release. reason if it cannot be read.
export type ChartRead =
  | { state: "read"; chart: HelmChart }
  | { state: "failed"; reason: string }

// Key for remembered refusals. The names of release Secrets change per revision, so there is one
// per namespace.
const chartsOf = (namespace: string) => `get Helm release Secrets ${namespace}`

// List of Helm releases installed in the cluster. Lists them by reading labels only, and fills in
// chart versions later, for the latest revisions only. Reads only when opened, when the scope
// changes and when asked. Revision contents do not change, so each chart version is read only once.
export function useHelmReleases({
  api,
  connectionId,
  active,
  scope,
  reconnects,
  changes,
  refusals,
  brief,
}: {
  api: Pick<ClusterApi, "readObjects" | "helmChart">
  connectionId: string
  // Whether it is on screen. Does not read while hidden.
  active: boolean
  // Namespace to read. null means all.
  scope: string | null
  reconnects: number
  // Number of times resources have been changed in this tab.
  changes: number
  refusals: Map<string, string>
  brief: (reason: string) => string
}) {
  const list = useRead(
    () =>
      api.readObjects(connectionId, HELM_STORE_KIND, {
        namespace: scope ?? undefined,
        labelSelector: HELM_SELECTOR,
        fields: HELM_FIELDS,
      }),
    {
      key: JSON.stringify([connectionId, scope]),
      every: "open",
      active,
      reloads: reconnects + changes,
    },
  )
  // Even if a re-read fails, keeps the rows read before and says they are stale.
  const table = list.value?.table
  const found = useMemo(
    () => (table ? releasesOf(table.rows.map(({ object }) => object)) : null),
    [table],
  )
  const releases = found?.releases ?? null

  // Results per uid of the latest revision Secret. Results arriving after the scope changes do not
  // mix into the values of other releases.
  const [charts, setCharts] = useState<ReadonlyMap<string, ChartRead>>(
    new Map(),
  )
  // Those already started.
  const asked = useRef(new Set<string>())
  const [limit, setLimit] = useState(CHART_BATCH)
  const [asks, setAsks] = useState(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Forgets only what could not be read, so that it can be read again.
  const forget = useCallback(() => {
    setCharts((charts) => {
      const kept = new Map(charts)
      for (const [uid, { state }] of charts)
        if (state === "failed") {
          kept.delete(uid)
          asked.current.delete(uid)
        }
      return kept
    })
    setAsks((asks) => asks + 1)
  }, [])
  const connected = useRef(reconnects)
  useEffect(() => {
    if (connected.current === reconnects) return
    connected.current = reconnects
    forget()
  }, [reconnects, forget])

  // biome-ignore lint/correctness/useExhaustiveDependencies: asks triggers reading again after forgetting what could not be read
  useEffect(() => {
    if (!active || !releases) return
    let stopped = false
    // In a refused namespace, the remaining releases are not sent (every release is rejected for
    // the same permission).
    const send = heldRefusals(refusals, reconnects)
    const wanted = releases
      .slice(0, limit)
      .filter(({ latest }) => !asked.current.has(latest.uid))
    void settleLimited(
      wanted.map(({ namespace, latest: { uid, secret } }) => async () => {
        asked.current.add(uid)
        const outcome = await send(chartsOf(namespace), () =>
          api.helmChart(connectionId, namespace, secret),
        )
        if (!mounted.current) return
        const result: ChartRead =
          outcome.kind === "refused"
            ? { state: "failed", reason: outcome.error }
            : outcome.content
              ? { state: "read", chart: outcome.content }
              : { state: "failed", reason: outcome.problem ?? "" }
        setCharts((charts) => new Map(charts).set(uid, result))
      }),
      // Once the scope changes or the UI is hidden, what has not been sent yet is not sent.
      () => stopped,
    )
    return () => {
      stopped = true
    }
  }, [api, connectionId, active, releases, limit, asks, reconnects, refusals])

  const where = scope === null ? "" : ` in ${scope}`
  const refused = list.error !== "" && list.code === 403
  // Refused namespaces and reasons.
  const held = new Map(
    (releases ?? []).flatMap(({ namespace }): [string, string][] => {
      const reason = refusals.get(heldKey(reconnects, chartsOf(namespace)))
      return reason === undefined ? [] : [[namespace, reason]]
    }),
  )
  const waiting = Math.max(0, (releases?.length ?? 0) - limit)
  const notes: HelmNote[] = [
    ...(list.error
      ? [
          {
            id: "list",
            tone: refused ? ("muted" as const) : ("failed" as const),
            text: `${table ? `Could not refresh the Helm releases${where}. Showing what was read at ${daySeconds(list.readAt ?? 0, Date.now())}.` : `Can't tell which Helm releases exist${where}.`} ${list.code === null ? "" : "The cluster said: "}${brief(list.error)}${refused && scope === null ? ` ${singleNamespaceHint}` : ""}`,
          },
        ]
      : []),
    ...(table?.truncated
      ? [
          {
            id: "capped",
            tone: "warning" as const,
            text: `${cappedNote("revisions")} A release may have a newer revision than the one shown.`,
          },
        ]
      : []),
    ...(held.size > 0
      ? [
          {
            id: "charts",
            tone: "muted" as const,
            text: `Chart versions can't be read in ${[...held.keys()].join(", ")}. The cluster said: ${brief([...held.values()][0])}`,
          },
        ]
      : []),
    ...(waiting > 0
      ? [
          {
            id: "waiting",
            tone: "muted" as const,
            text: `Chart versions are loaded for the first ${limit} releases.`,
            action: {
              label: `Load ${Math.min(waiting, CHART_BATCH)} more`,
              onSelect: () => setLimit(limit + CHART_BATCH),
            },
          },
        ]
      : []),
    ...(found && found.unreadable > 0
      ? [
          {
            id: "unreadable",
            tone: "warning" as const,
            text: `${plural(found.unreadable, "Secret")} labeled owner=helm could not be read as a release, because the name or version label is missing.`,
          },
        ]
      : []),
    {
      id: "stores",
      tone: "muted",
      text: "Only releases stored in Secrets are listed. Releases stored in ConfigMaps or SQL are not.",
    },
  ]
  return {
    releases,
    charts,
    // Number of releases within the range whose chart version is read.
    limit,
    notes,
    error: list.error !== "",
    loading: list.loading,
    readAt: list.readAt,
    refresh: () => {
      refusals.clear()
      forget()
      list.refresh()
    },
  }
}
