import { useMemo, useState } from "react"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { useRead } from "@/adapter/in/hooks/useRead"
import { errorMessage } from "@/domain/error-text"
import {
  HELM_FIELDS,
  HELM_STORE_KIND,
  type HelmContent,
  type HelmDecoded,
  type HelmResource,
  type HelmRevision,
  historySelector,
  releaseRefOf,
  revisionsOf,
} from "@/domain/helm-release"
import { isSecretKind } from "@/domain/manifest"
import type { Check } from "@/domain/references"
import type { ResourceKind, ResourceRef } from "@/domain/resource"
import { fieldSelector } from "@/domain/search-query"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// Upper limit on the number of resources whose existence is checked.
const EXISTENCE_LIMIT = 100

export type HelmView = "history" | "resources" | "values"

// Reads the masked contents, and the unmasked contents only while requested. Shows the masked
// contents until the unmasked ones arrive, and when the request is withdrawn, discards the unmasked
// contents and reverts immediately. revealed is not whether it has been requested but whether the
// unmasked contents are being shown now. Reading can take several seconds, so this is kept separate
// from the waiting state. If reading fails, withdraws the request and keeps only the reason. If it
// stayed requested, the re-read after reconnecting or returning from another view would show
// unmasked contents without a click.
function useHidden<T>(
  read: ((reveal: boolean) => Promise<ReadOutcome<HelmDecoded<T>>>) | null,
  reveal: boolean,
  {
    key,
    drop,
    ...options
  }: {
    key: string
    // Withdraws the request.
    drop: () => void
    active: boolean
    reloads: number
  },
) {
  const every = "open"
  const hidden = useRead(read && (() => read(false)), {
    key,
    every,
    ...options,
  })
  const plain = useRead(read && reveal ? () => read(true) : null, {
    key: JSON.stringify([key, reveal]),
    every,
    ...options,
  })
  const revealed = reveal && plain.value?.content != null
  // Reason it could not be read. Not shown once the target changes or the connection is
  // reconnected.
  const place = JSON.stringify([key, options.reloads])
  const [failure, setFailure] = useState({ place: "", error: "", problem: "" })
  const unread = { error: plain.error, problem: plain.value?.problem ?? "" }
  if (
    reveal &&
    !revealed &&
    !plain.loading &&
    (unread.error || unread.problem)
  ) {
    setFailure({ place, ...unread })
    drop()
  }
  const failed = !reveal && failure.place === place ? failure : null
  const { value } = revealed ? plain : hidden
  const problem = failed?.problem || value?.problem || ""
  return {
    value: value?.content ?? null,
    hidden: hidden.value?.content ?? null,
    problem,
    error: hidden.error || plain.error || (failed?.error ?? ""),
    loading: hidden.loading || plain.loading,
    revealed,
    revealing: reveal && !revealed,
    refresh: () => {
      setFailure({ place: "", error: "", problem: "" })
      hidden.refresh()
      if (revealed) plain.refresh()
      else if (reveal) drop()
    },
  }
}

// History of one release, contents of the selected revision, existence of its resources, and
// differences between two revisions. Values are read masked. Only when reveal is called is that
// revision (or comparison) re-read unmasked, and switching to another one returns to the masked
// state.
export function useHelmRelease({
  api,
  connectionId,
  namespace,
  name,
  kinds,
  active,
  reconnects,
  refusals,
  brief,
}: {
  api: Pick<
    ClusterApi,
    "readObject" | "readObjects" | "helmRelease" | "helmCompare"
  >
  connectionId: string
  // Where the revision Secrets are.
  namespace: string
  name: string
  kinds: readonly ResourceKind[]
  active: boolean
  reconnects: number
  refusals: Map<string, string>
  brief: (reason: string) => string
}) {
  const [view, setView] = useState<HelmView>("history")
  const target = JSON.stringify([connectionId, namespace, name])
  const history = useRead(
    () =>
      api.readObjects(connectionId, HELM_STORE_KIND, {
        namespace,
        labelSelector: historySelector(name),
        fields: HELM_FIELDS,
      }),
    { key: target, every: "open", active, reloads: reconnects },
  )
  const table = history.value?.table
  const revisions = useMemo(
    () =>
      table
        ? revisionsOf(table.rows.map(({ object }) => object)).revisions
        : [],
    [table],
  )
  const latest = revisions[0] ?? null

  const [picked, setPicked] = useState("")
  const selected = revisions.find(({ uid }) => uid === picked) ?? latest
  // Revision shown unmasked. Only one.
  const [revealed, setRevealed] = useState("")
  const release = useHidden(
    selected
      ? (reveal: boolean) =>
          api.helmRelease(connectionId, namespace, selected.secret, reveal)
      : null,
    revealed !== "" && revealed === selected?.uid,
    {
      // Also re-reads a rewritten revision (its status and description text change).
      key: JSON.stringify([target, selected?.uid, selected?.status]),
      drop: () => setRevealed(""),
      active,
      reloads: reconnects,
    },
  )
  // The unmasked read does not include resources, so only the values and description text are
  // overlaid on the object read masked.
  const read = release.hidden
  const shown = release.value
  const value = useMemo(
    () =>
      read &&
      shown && {
        ...read,
        values: shown.values,
        description: shown.description,
      },
    [read, shown],
  )
  const content = { ...release, value }

  // Number of resources whose existence check has finished.
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  // Checks up to 100 resources in the order written. Hooks usually disappear after running, so they
  // are not checked. Results are kept by position within resources (the manifest of a revision does
  // not change).
  const existenceOf = async ({ resources, namespace: into }: HelmContent) => {
    const scope = { api, connectionId, refusals, reconnects }
    const reader = objectReader(scope)
    const send = heldRefusals(refusals, reconnects)
    const exists = async (ref: ResourceRef): Promise<Check> => {
      if (!isSecretKind(ref.kind)) return reader.one(ref, ["metadata/name"])
      // Secrets are checked with a metadata-only list that carries no values.
      const outcome = await send(listOf(ref.kind, ref.namespace ?? ""), () =>
        api.readObjects(connectionId, ref.kind, {
          namespace: ref.namespace ?? undefined,
          fieldSelector: fieldSelector("metadata.name", ref.name),
          fields: ["metadata/name"],
        }),
      )
      if (outcome.kind === "refused")
        return { state: "unknown", reason: outcome.error }
      return outcome.table.rows.length > 0
        ? { state: "found", object: null }
        : { state: "missing" }
    }
    const wanted = resources
      .flatMap((resource, at) => {
        const ref = resource.hook
          ? null
          : releaseRefOf(kinds, resource, into || namespace)
        return ref ? [{ at, ref }] : []
      })
      .slice(0, EXISTENCE_LIMIT)
    const results = await settleLimited(
      wanted.map(
        ({ ref }) =>
          () =>
            exists(ref),
      ),
      undefined,
      undefined,
      setProgress,
    )
    const checks = new Map<number, Check>()
    wanted.forEach(({ at }, index) => {
      const result = results[index]
      checks.set(
        at,
        result.status === "fulfilled"
          ? result.value
          : { state: "unknown", reason: errorMessage(result.reason) },
      )
    })
    return { kind: "read" as const, readAt: Date.now(), checks }
  }

  const existence = useRead(
    view === "resources" && read && selected === latest
      ? () => existenceOf(read)
      : null,
    {
      key: JSON.stringify([target, latest?.uid]),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  // The pair chosen for comparison. Not compared until clicked. Holds the revisions themselves so
  // that it is clear what was compared even if the history grows later.
  const [pair, setPair] = useState<{
    from: HelmRevision
    to: HelmRevision
  } | null>(null)
  const [pairRevealed, setPairRevealed] = useState(false)
  const comparison = useHidden(
    pair
      ? (reveal: boolean) =>
          api.helmCompare(
            connectionId,
            namespace,
            pair.from.secret,
            pair.to.secret,
            reveal,
          )
      : null,
    pairRevealed,
    {
      key: JSON.stringify([target, pair?.from.uid, pair?.to.uid]),
      drop: () => setPairRevealed(false),
      active,
      reloads: reconnects,
    },
  )

  return {
    view,
    onViewChange: setView,
    revisions,
    truncated: table?.truncated ?? false,
    history: {
      read: history.value !== null,
      loading: history.loading,
      error: brief(history.error),
    },
    selected,
    latest,
    onSelect: (uid: string) => {
      setPicked(uid)
      setRevealed("")
    },
    content: {
      ...content,
      error: brief(content.error),
      onReveal: () => setRevealed(selected?.uid ?? ""),
      onHide: () => setRevealed(""),
    },
    existence: {
      checks: existence.value?.checks ?? null,
      loading: existence.loading,
      progress,
      readAt: existence.readAt,
      brief,
    },
    // Decides what to open the same way as the place where existence was checked.
    refOf: (resource: HelmResource, into: string) =>
      releaseRefOf(kinds, resource, into || namespace),
    comparison: {
      ...comparison,
      pair,
      error: brief(comparison.error),
      onCompare: (from: HelmRevision, to: HelmRevision) => {
        // Re-reads when comparing the same pair again (such as after a failure).
        if (pair?.from.uid === from.uid && pair.to.uid === to.uid)
          return comparison.refresh()
        setPairRevealed(false)
        setPair({ from, to })
      },
      onClear: () => {
        setPairRevealed(false)
        setPair(null)
      },
      onReveal: () => setPairRevealed(true),
      onHide: () => setPairRevealed(false),
    },
    refresh: () => {
      refusals.clear()
      history.refresh()
      content.refresh()
      existence.refresh()
      if (pair) comparison.refresh()
    },
  }
}

export type HelmReleaseValue = ReturnType<typeof useHelmRelease>
