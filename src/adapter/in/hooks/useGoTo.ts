import { useCallback, useEffect, useRef, useState } from "react"
import { readScoped } from "@/adapter/in/hooks/read-scoped"
import { errorMessage } from "@/domain/error-text"
import { isForbidden } from "@/domain/refused"
import {
  kindKey,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Time from finishing typing the kind until reading the list starts.
export const GO_TO_DELAY_MS = 200

export type GoToRead =
  | { state: "idle" }
  | { state: "reading" }
  // note is the notice shown when the readable range is not everything.
  | { state: "read"; table: ResourceTable; note: string | null }
  | { state: "failed"; reason: string }

const IDLE: GoToRead = { state: "idle" }
const READING: GoToRead = { state: "reading" }

// Whether the Go To box is open.
export function useGoTo() {
  const [open, setOpen] = useState(false)
  return {
    open,
    show: useCallback(() => setOpen(true), []),
    close: useCallback(() => setOpen(false), []),
  }
}

// Reads the list of each typed kind only once. Discards it when the box is closed. If listing all
// namespaces is rejected, reads only the namespaces whose rows were read before. If it cannot be
// read, retry reads it again.
export function useGoToRows(
  api: Pick<ClusterApi, "listResources">,
  connectionId: string | null,
  kind: ResourceKind | null,
  usedNamespaces: readonly string[],
): { read: GoToRead; retry: () => void } {
  const [reads, setReads] = useState<Record<string, GoToRead>>({})
  const asked = useRef(new Set<string>())
  const key = kind && kindKey(kind)
  const start = () => {
    if (connectionId === null || !kind || key === null) return
    asked.current.add(key)
    const keep = (read: GoToRead) =>
      setReads((current) => ({ ...current, [key]: read }))
    keep(READING)
    void readRows(api, connectionId, kind, usedNamespaces).then(keep, (cause) =>
      keep({ state: "failed", reason: errorMessage(cause) }),
    )
  }
  const latest = useRef(start)
  useEffect(() => {
    latest.current = start
  })
  useEffect(() => {
    if (connectionId === null || key === null || asked.current.has(key)) return
    const timer = setTimeout(() => latest.current(), GO_TO_DELAY_MS)
    return () => clearTimeout(timer)
  }, [connectionId, key])
  return {
    // Shows that it is reading also while waiting to start.
    read: key === null ? IDLE : (reads[key] ?? READING),
    retry: start,
  }
}

async function readRows(
  api: Pick<ClusterApi, "listResources">,
  connectionId: string,
  kind: ResourceKind,
  used: readonly string[],
): Promise<GoToRead> {
  const read = (namespace?: string) =>
    api.listResources(connectionId, kind, undefined, undefined, namespace)
  try {
    const table = await read()
    return {
      state: "read",
      table,
      note: table.truncated
        ? `Only the first ${table.rows.length.toLocaleString("en-US")} ${kind.label} were read. Open the list to search the rest.`
        : null,
    }
  } catch (cause) {
    if (!isForbidden(cause) || !kind.namespaced || used.length === 0)
      throw cause
    const { table, gaps } = await readScoped(used, read, new Map())
    const names = used.filter(
      (name) => !gaps.some(({ namespace }) => namespace === name),
    )
    return {
      state: "read",
      table,
      note: `You cannot list ${kind.label} in all namespaces. Only these were read: ${names.join(", ")}.`,
    }
  }
}
