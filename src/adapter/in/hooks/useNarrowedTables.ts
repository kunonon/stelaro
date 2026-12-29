import { useEffect, useRef, useState } from "react"
import {
  combineScoped,
  type ScopedTable,
  settleLimited,
} from "@/adapter/in/hooks/read-scoped"
import { useRefreshLoop } from "@/adapter/in/hooks/useAutoRefresh"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import { errorMessage } from "@/domain/error-text"
import type { NamespaceScope } from "@/domain/namespace-scope"
import { isForbidden, RefusedError } from "@/domain/refused"
import { kindKey, type ResourceKind } from "@/domain/resource"
import type { ApiSelectors } from "@/domain/search-query"
import type { ClusterApi } from "@/port/cluster-api"

// Wait before sending a finished condition. Does not read per character while a word is still being
// corrected.
const SEND_DELAY_MS = 300

// Kind re-read with the condition.
export interface NarrowTarget {
  kind: ResourceKind
  // Scope to read. All or one namespace uses one URL; two or more read per namespace.
  scope: NamespaceScope
  selectors: ApiSelectors
}

interface NarrowedRead {
  // The last table read. Kept even if a re-read fails.
  read: (ScopedTable & { readAt: number }) | null
  // Reason of the last failure. Empty once read.
  error: string
  // Whether the last failure was a refusal for lack of permission (403).
  refused: boolean
}

const NOTHING: ReadonlyMap<string, NarrowedRead> = new Map()

// A list cut off at the limit, re-read with the search conditions passed to the API server. Rows
// beyond 5,000 are also included if they match. Does not read while targets is empty. When the
// conditions or scope change, does not return the previous results and waits a little before
// reading. While on screen, re-reads according to the refresh mode (RefreshModeContext). After
// changes in this tab (changes), reconnects (reloads) and adding annotation columns, reads once
// regardless of the mode. Refused (403) ones are not requested again in the background.
export function useNarrowedTables(
  api: Pick<ClusterApi, "listResources">,
  connectionId: string,
  targets: readonly NarrowTarget[],
  {
    active,
    interval,
    reloads,
    changes,
  }: { active: boolean; interval: number; reloads: number; changes: number },
) {
  const { fieldsOf, fieldsKeyOf } = useListFields()
  const key =
    targets.length === 0
      ? ""
      : JSON.stringify(
          targets.map(({ kind, scope, selectors }) => [
            kindKey(kind),
            scope,
            selectors,
          ]),
        )
  const [settledKey, setSettledKey] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), SEND_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key])
  const [held, setHeld] = useState({ key: "", kinds: NOTHING })
  // Whether the user asked for a refresh and it has not finished reading.
  const [pressed, setPressed] = useState(false)
  const kinds = held.key === key ? held.kinds : NOTHING
  // Remembered refused namespaces ("" when read with one URL) and reasons. Held per kind and
  // discarded when asked changes.
  const refusals = useRef({
    asked: "",
    kinds: new Map<string, Map<string, string>>(),
  })
  const asks = useRef(0)

  const read = async (isStale: () => boolean) => {
    const asked = `${key}/${reloads}/${changes}/${asks.current}`
    if (refusals.current.asked !== asked)
      refusals.current = { asked, kinds: new Map() }
    const refusedBy = refusals.current.kinds
    const refusedOf = (kind: ResourceKind) => {
      const refused = refusedBy.get(kindKey(kind)) ?? new Map<string, string>()
      refusedBy.set(kindKey(kind), refused)
      return refused
    }
    // Lines up the kind and namespace pairs in one sequence to keep the limit on concurrent reads.
    const jobs = targets.flatMap((target) =>
      (target.scope.length === 0 ? [undefined] : target.scope)
        .filter((namespace) => !refusedOf(target.kind).has(namespace ?? ""))
        .map((namespace) => ({ target, namespace })),
    )
    const results = await settleLimited(
      jobs.map(
        ({ target: { kind, selectors }, namespace }) =>
          () =>
            api.listResources(
              connectionId,
              kind,
              selectors.fieldSelector,
              selectors.labelSelector,
              namespace,
              fieldsOf(kind),
            ),
      ),
      isStale,
    )
    if (isStale()) return
    const readAt = Date.now()
    const settle = ({ kind, scope }: NarrowTarget): ScopedTable => {
      const refused = refusedOf(kind)
      const own = new Map(
        jobs.flatMap(({ target, namespace }, at) =>
          target.kind === kind ? [[namespace ?? "", results[at]]] : [],
        ),
      )
      if (scope.length > 1) return combineScoped(scope, own, refused)
      const name = scope[0] ?? ""
      const result = own.get(name)
      if (result?.status === "fulfilled")
        return { table: result.value, gaps: [], cappedIn: [] }
      const cause =
        result?.reason ?? new RefusedError(403, refused.get(name) ?? "")
      if (isForbidden(cause)) refused.set(name, String(cause))
      throw cause
    }
    setHeld((before) => {
      const previous = before.key === key ? before.kinds : NOTHING
      return {
        key,
        kinds: new Map(
          targets.map((target): [string, NarrowedRead] => {
            const id = kindKey(target.kind)
            try {
              return [
                id,
                {
                  read: { ...settle(target), readAt },
                  error: "",
                  refused: false,
                },
              ]
            } catch (cause) {
              return [
                id,
                {
                  read: previous.get(id)?.read ?? null,
                  error: errorMessage(cause),
                  refused: isForbidden(cause),
                },
              ]
            }
          }),
        ),
      }
    })
    setPressed(false)
    // If all are refused, the next is not scheduled.
    return targets.some(
      ({ kind, scope }) => refusedOf(kind).size < Math.max(1, scope.length),
    )
  }
  const reload = useRefreshLoop(
    key !== "" && settledKey === key && active ? read : null,
    [
      api,
      connectionId,
      key,
      reloads,
      changes,
      fieldsKeyOf(targets.map(({ kind }) => kind)),
    ],
    interval,
    kinds !== NOTHING,
  )

  return {
    // Whether there is something to read with the condition.
    wanted: key !== "",
    // Whether waiting for results of the current condition.
    loading: key !== "" && (kinds === NOTHING || pressed),
    of: (kind: ResourceKind) => kinds.get(kindKey(kind)) ?? null,
    kinds,
    refresh: () => {
      asks.current += 1
      setPressed(true)
      reload()
    },
  }
}
