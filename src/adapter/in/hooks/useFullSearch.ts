import { useEffect, useRef, useState } from "react"
import { mergeTables } from "@/adapter/in/hooks/read-scoped"
import { useListFields } from "@/adapter/in/hooks/useListFields"
import { errorMessage } from "@/domain/error-text"
import type { NamespaceScope } from "@/domain/namespace-scope"
import { isExpired } from "@/domain/refused"
import {
  LIST_LIMIT,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import { listFieldsOf } from "@/domain/row-fields"
import type { ClusterApi } from "@/port/cluster-api"

// Where to search, and with what conditions, in a list cut off at the limit.
export interface FullSearchTarget {
  // Marker built from the search text, kind and scope. When it changes, discards the results and
  // returns to the plain list.
  key: string
  kind: ResourceKind
  // The cut-off namespaces. If empty, reads the single all-namespaces URL.
  cappedIn: NamespaceScope
  // The current list. Rows of namespaces that are not cut off are taken from here without
  // re-reading.
  table: ResourceTable
  filter: (table: ResourceTable) => ResourceTable
}

export interface FullSearch {
  // reading means still reading, done means read to the end, stopped means canceled, failed means
  // reading broke off partway.
  state: "reading" | "done" | "stopped" | "failed"
  // Rows that match the conditions. Holds up to LIST_LIMIT rows.
  table: ResourceTable
  // Number read and number found.
  read: number
  found: number
  // Reason reading broke off.
  reason: string
  // Time it finished reading or stopped (milliseconds). null while in progress.
  endedAt: number | null
}

// Reads a list that was cut off at the limit (LIST_LIMIT) from the start, one page at a time to the
// end, and keeps only matching rows. It reads from the start, not from where it was cut off, so
// that the results reflect a single point in time (while the continuation key is valid, contents
// from the same point in time are returned). Reads only once, when asked, and does not re-read in
// the background. Stops requesting pages when canceled or when the conditions change. While off
// screen (hidden tab, during the map, hidden window), waits without requesting the next page and
// continues on return.
export function useFullSearch(
  api: Pick<ClusterApi, "listPage">,
  connectionId: string,
  // Marker of the current list conditions. If it differs from the one at the start, results are not
  // shown.
  key: string,
  // Whether the list is on screen.
  active = true,
) {
  const { fieldsOf, annotationsOf } = useListFields()
  // fields are the object fields requested when reading.
  const [run, setRun] = useState<{
    key: string
    kind: ResourceKind
    fields: readonly string[]
    search: FullSearch
  } | null>(null)
  // The current read. Replaced on cancellation and when the conditions change.
  const token = useRef({})
  // Function that lets a read waiting for the UI to come back continue.
  const waiting = useRef<(() => void) | null>(null)
  const shown = useRef(active)
  useEffect(() => {
    shown.current = active
    const resume = () => {
      if (!shown.current || document.hidden) return
      waiting.current?.()
      waiting.current = null
    }
    resume()
    document.addEventListener("visibilitychange", resume)
    return () => document.removeEventListener("visibilitychange", resume)
  }, [active])
  // biome-ignore lint/correctness/useExhaustiveDependencies: stops reading and discards the results when the conditions change
  useEffect(
    () => () => {
      token.current = {}
      setRun(null)
    },
    [connectionId, key],
  )
  // If an annotation column is added after starting, the results do not have its values. A blank
  // cell cannot be told apart from "no annotation", so it stops reading, discards the results and
  // has the user search again.
  const lacking =
    run !== null &&
    listFieldsOf(run.kind, annotationsOf(run.kind)).some(
      (field) => !run.fields.includes(field),
    )
  useEffect(() => {
    if (!lacking) return
    token.current = {}
    setRun(null)
  }, [lacking])

  const start = async (target: FullSearchTarget) => {
    const mine = {}
    token.current = mine
    const { kind, cappedIn, filter } = target
    const fields = fieldsOf(kind)
    const kept =
      cappedIn.length === 0
        ? null
        : filter({
            ...target.table,
            truncated: false,
            rows: target.table.rows.filter(
              ({ namespace }) =>
                namespace === null || !cappedIn.includes(namespace),
            ),
          })
    let read =
      cappedIn.length === 0
        ? 0
        : target.table.rows.filter(
            ({ namespace }) =>
              namespace === null || !cappedIn.includes(namespace),
          ).length
    let found = kept?.rows.length ?? 0
    let table: ResourceTable = kept ?? {
      ...target.table,
      truncated: false,
      rows: [],
    }
    const show = (
      state: FullSearch["state"],
      reason = "",
      endedAt: number | null = Date.now(),
    ) =>
      setRun({
        key: target.key,
        kind,
        fields,
        search: {
          state,
          // While it has not read to the end, makes clear that the results cover only the range
          // read.
          table: { ...table, truncated: state !== "done" },
          read,
          found,
          reason,
          endedAt,
        },
      })
    show("reading", "", null)
    try {
      for (const namespace of cappedIn.length === 0 ? [undefined] : cappedIn) {
        let next: string | null = null
        let offset = 0
        do {
          if (!shown.current || document.hidden) {
            await new Promise<void>((resolve) => {
              waiting.current = resolve
            })
            if (token.current !== mine) return
          }
          const page = await api.listPage(
            connectionId,
            kind,
            { namespace, next, offset },
            fields,
          )
          if (token.current !== mine) return
          offset += page.table.rows.length
          read += page.table.rows.length
          const matched = filter(page.table)
          found += matched.rows.length
          const merged = mergeTables([
            ["", table],
            [namespace ?? "", matched],
          ])
          table = { ...merged, rows: merged.rows.slice(0, LIST_LIMIT) }
          next = page.next
          if (next !== null) show("reading", "", null)
        } while (next !== null)
      }
      show("done")
    } catch (cause) {
      if (token.current !== mine) return
      show(
        "failed",
        isExpired(cause)
          ? "the cluster no longer keeps the state this search started from"
          : errorMessage(cause),
      )
    }
  }

  const search = run?.key === key && !lacking ? run.search : null
  return {
    search,
    start,
    // Cancels. Keeps the results read so far.
    stop: () => {
      token.current = {}
      setRun(
        (current) =>
          current && {
            ...current,
            search: {
              ...current.search,
              state: "stopped",
              endedAt: Date.now(),
            },
          },
      )
    },
    // Discards the results and returns to the plain list.
    clear: () => {
      token.current = {}
      setRun(null)
    },
  }
}
