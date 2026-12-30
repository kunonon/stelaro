import { useEffect, useMemo, useState } from "react"
import { heldRefusals, type Send } from "@/adapter/in/hooks/held-refusals"
import { useRead } from "@/adapter/in/hooks/useRead"
import { checkRows } from "@/adapter/in/hooks/useReferences"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { locateFindings, type ManifestProblem } from "@/domain/manifest"
import {
  referenceFindings,
  writtenReferences,
} from "@/domain/manifest-references"
import { referenceKey } from "@/domain/references"
import type { ClusterApi } from "@/port/cluster-api"

// Checks once the set of references has not changed for this long. Does not ask about names being
// typed.
export const REFERENCE_CHECK_DELAY_MS = 1_000

// Findings on whether the ConfigMaps, Secrets, PVCs and ServiceAccounts written in the Pod
// definition of the text, and their keys, exist in the cluster. Does not stop saving (the consumer
// may be created first). For Secrets, receives only the names of missing keys. Returns them
// appended after the passed problems (findings determined by the text alone). Results are rechecked
// when reloads advances, on becoming active again and on returning from another app (such as
// kubectl). If there are failures that may pass with waiting, also checks every 30 seconds.
export function useReferenceProblems(
  api: Pick<ClusterApi, "readObject" | "checkSecret">,
  connectionId: string,
  {
    problems,
    manifest,
    text,
    namespace,
    active,
    reconnects,
    reloads,
    refusals,
    brief,
  }: {
    problems: ManifestProblem[]
    // Value read from the text. null while there is a syntax error.
    manifest: unknown
    text: string
    // Namespace to look for references in.
    namespace: string
    // Whether to check. false until editing starts and while off screen.
    active: boolean
    reconnects: number
    // Count that triggers a recheck when it advances (something was created or changed in this tab,
    // Refresh was clicked).
    reloads: number
    refusals: Map<string, string>
    brief: (reason: string) => string
  },
): ManifestProblem[] {
  const rows = useMemo(() => writtenReferences(manifest), [manifest])
  const wanted =
    rows.length === 0
      ? ""
      : JSON.stringify([
          namespace,
          ...rows
            .map((row) => [
              referenceKey(row),
              ...[...new Set(row.uses.map(({ key }) => key))].sort(),
            ])
            .sort(),
        ])
  // The set being checked. Not changed while half-written text cannot be read (so as not to recheck
  // every time it becomes readable).
  const [settled, setSettled] = useState({ wanted: "", namespace, rows })
  const isSettled = wanted === settled.wanted
  const broken = manifest === null
  // biome-ignore lint/correctness/useExhaustiveDependencies: rows are recreated on every keystroke, so they are recounted only when the set changes
  useEffect(() => {
    if (!active || broken || isSettled) return
    const timer = setTimeout(
      () => setSettled({ wanted, namespace, rows }),
      REFERENCE_CHECK_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [active, broken, wanted, isSettled])
  // Whether the last results have failures that may pass with waiting.
  const [retrying, setRetrying] = useState(false)
  const { value, refresh } = useRead(
    // Treated as closed while hidden, and re-read on return.
    active && settled.wanted !== ""
      ? async () => {
          let retryable = false
          const held = heldRefusals(refusals, reconnects)
          const send: Send = async (what, go) => {
            const outcome = await held(what, go)
            if (outcome.kind === "refused" && outcome.retryable)
              retryable = true
            return outcome
          }
          const checks = await checkRows(
            api,
            send,
            connectionId,
            settled.namespace,
            settled.rows,
          )
          setRetrying(retryable)
          return { kind: "read" as const, readAt: Date.now(), checks }
        }
      : null,
    {
      key: JSON.stringify([connectionId, settled.wanted]),
      every: retrying ? "30s" : "open",
      active,
      reloads: reconnects + reloads,
    },
  )
  // The New screen has no Refresh. On returning after creating the reference outside, the missing
  // finding is not left.
  const paused = useRefreshMode() === "paused"
  const rechecks = active && value !== null && !paused
  useEffect(() => {
    if (!rechecks) return
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [rechecks, refresh])
  return useMemo(
    () =>
      active && value && isSettled
        ? [
            ...problems,
            ...locateFindings(
              text,
              referenceFindings(manifest, namespace, value.checks, brief),
            ),
          ]
        : problems,
    [problems, active, value, isSettled, text, manifest, namespace, brief],
  )
}
