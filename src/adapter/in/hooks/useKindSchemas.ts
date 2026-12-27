import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import { type KindSchema, kindSchema } from "@/domain/schema"
import type { ClusterApi } from "@/port/cluster-api"

export interface SchemaKind {
  group: string
  version: string
  kind: string
}

// unpublished means the cluster does not publish the definitions of the group/version (such as
// clusters older than 1.27). If it is read and schema is null, the definitions do not describe the
// fields of that kind.
type Known =
  | { state: "reading" }
  | { state: "read"; schema: KindSchema | null }
  | { state: "unpublished" }
  | { state: "failed"; reason: string }

const keyOf = ({ group, version, kind }: SchemaKind) =>
  `${group}/${version}/${kind}`

// Reads and holds the definitions of kinds the cluster publishes. Rust ensures only one request per
// group/version. When the connection is reconnected (reconnects advances), reads the kinds already
// read once more. Uses the previous definitions until reading finishes.
export function useKindSchemas(
  api: Pick<ClusterApi, "readSchema">,
  connectionId: string,
  reconnects: number,
) {
  const [known, setKnown] = useState<ReadonlyMap<string, Known>>(new Map())
  const asked = useRef(new Map<string, SchemaKind>())
  // Number of the last request per kind. A request that was waiting on the previous connection is
  // not taken in even if it arrives after the re-read.
  const latest = useRef(new Map<string, number>())
  const read = useCallback(
    (kind: SchemaKind) => {
      const key = keyOf(kind)
      asked.current.set(key, kind)
      const turn = (latest.current.get(key) ?? 0) + 1
      latest.current.set(key, turn)
      const put = (next: Known) => {
        if (latest.current.get(key) !== turn) return
        setKnown((known) =>
          // Definitions that were read are not cleared during a re-read or on its failure.
          known.get(key)?.state === "read" &&
          (next.state === "reading" || next.state === "failed")
            ? known
            : new Map(known).set(key, next),
        )
      }
      put({ state: "reading" })
      api.readSchema(connectionId, kind).then(
        (outcome) =>
          put(
            outcome.kind === "read"
              ? { state: "read", schema: kindSchema(kind, outcome) }
              : outcome.code === 404
                ? { state: "unpublished" }
                : { state: "failed", reason: outcome.error },
          ),
        (cause) => put({ state: "failed", reason: errorMessage(cause) }),
      )
    },
    [api, connectionId],
  )
  const seen = useRef(reconnects)
  useEffect(() => {
    if (seen.current === reconnects) return
    seen.current = reconnects
    for (const kind of asked.current.values()) read(kind)
  }, [reconnects, read])
  return useMemo(
    () => ({
      // Reads if the kind has not been requested yet.
      want: (kind: SchemaKind) => {
        if (!asked.current.has(keyOf(kind))) read(kind)
      },
      retry: read,
      schemaOf: (group: string, version: string, kind: string) => {
        const found = known.get(keyOf({ group, version, kind }))
        return found?.state === "read" ? found.schema : null
      },
      // Reason explanations and validation are unavailable. null while reading and when available.
      // reason is why it could not be read.
      noteOf: (kind: SchemaKind): { text: string; reason: string } | null => {
        const found = known.get(keyOf(kind))
        if (!found || found.state === "reading") return null
        if (found.state === "failed")
          return {
            text: "Fields are not checked, because their definitions could not be read:",
            reason: found.reason,
          }
        if (found.state === "read" && found.schema) return null
        const group = kind.group ? `${kind.group}/` : ""
        return {
          text:
            found.state === "unpublished"
              ? `Fields are not checked, because this cluster does not publish definitions for ${group}${kind.version}.`
              : `Fields are not checked, because this cluster does not publish the fields of ${kind.kind}.`,
          reason: "",
        }
      },
    }),
    [known, read],
  )
}
