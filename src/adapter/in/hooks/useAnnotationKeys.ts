import { useState } from "react"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { errorMessage } from "@/domain/error-text"
import { type KeyCount, keyCounts } from "@/domain/key-columns"
import { LAST_APPLIED } from "@/domain/manifest"
import type { NamespaceScope } from "@/domain/namespace-scope"
import { kindKey, type ResourceKind } from "@/domain/resource"
import { annotationsOf } from "@/domain/row-labels"
import type { ClusterApi } from "@/port/cluster-api"

interface AnnotationKeys {
  // done means at least one was read, failed means none was
  state: "idle" | "reading" | "done" | "failed"
  // null when none of the read rows can determine whether there are annotations
  keys: KeyCount[] | null
  // Whether there is more beyond the page read
  more: boolean
  // Whether it was read separately per namespace
  each: boolean
  // Namespaces that could not be read, and why. When the whole was read with one URL, namespace is
  // undefined.
  gaps: { namespace: string | undefined; reason: string }[]
}

const UNREAD: AnnotationKeys = {
  state: "idle",
  keys: [],
  more: false,
  each: false,
  gaps: [],
}

// Keys that can be added as annotation columns. Annotations are not on rows, so one page (500
// items) is read only when asked.
// A list narrowed to namespaces is read per narrowed namespace, showing what was read even if some
// are rejected.
// last-applied-configuration is not a candidate.
export function useAnnotationKeys(
  api: Pick<ClusterApi, "listPage">,
  connectionId: string,
  kind: ResourceKind,
  scope: NamespaceScope,
) {
  const key = JSON.stringify([kindKey(kind), scope])
  const [held, setHeld] = useState({ key: "", ...UNREAD })
  const read = () => {
    setHeld({ key, ...UNREAD, state: "reading" })
    const namespaces = kind.namespaced && scope.length > 0 ? scope : [undefined]
    settleLimited(
      namespaces.map(
        (namespace) => () =>
          api.listPage(
            connectionId,
            kind,
            { namespace, next: null, offset: 0 },
            ["metadata/annotations"],
          ),
      ),
    ).then((results) => {
      const pages = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      )
      const keys = keyCounts(
        pages.flatMap(({ table }) => table.rows),
        annotationsOf,
      )
      const result: AnnotationKeys = {
        state: pages.length > 0 ? "done" : "failed",
        keys: keys?.filter(({ key }) => key !== LAST_APPLIED) ?? null,
        more: pages.some(({ next }) => next !== null),
        each: namespaces.length > 1,
        gaps: results.flatMap((result, at) =>
          result.status === "rejected"
            ? [
                {
                  namespace: namespaces[at],
                  reason: errorMessage(result.reason),
                },
              ]
            : [],
        ),
      }
      // Discard results arriving after moving to another list
      setHeld((current) => (current.key === key ? { key, ...result } : current))
    })
  }
  return { ...(held.key === key ? held : UNREAD), read }
}
