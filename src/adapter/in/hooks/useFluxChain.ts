import { useEffect, useMemo, useRef } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { errorMessage } from "@/domain/error-text"
import {
  expands,
  FLUX_CHAIN_FIELDS,
  FLUX_LIMIT,
  type FluxLink,
  fluxChain,
  fluxKey,
  fluxStamp,
  isFluxKind,
  upstreamOf,
} from "@/domain/flux-chain"
import { helmReleaseTarget } from "@/domain/helm-release"
import { FLUX_HELM_RELEASE } from "@/domain/managed-by"
import type { Check } from "@/domain/references"
import type { RelatedRef } from "@/domain/resource"

// Reads the upstream one step at a time, nearest first. Does not follow past objects that are
// healthy.
async function readChecks(
  context: DetailContext,
  root: unknown,
  rootRef: RelatedRef,
): Promise<Map<string, Check>> {
  const { kinds, kindList } = context
  const reader = objectReader(context)
  const checks = new Map<string, Check>()
  const readOne = async (ref: RelatedRef): Promise<Check> => {
    const { kind, error } = listedKind(kinds, kindList, ref)
    if (!kind) return { state: "unknown", reason: error }
    return reader.one(
      {
        kind,
        namespace: kind.namespaced ? ref.namespace : null,
        name: ref.name,
      },
      FLUX_CHAIN_FIELDS,
    )
  }
  const followed = new Set([fluxKey(rootRef)])
  let links: FluxLink[] = upstreamOf(root, rootRef)
  while (links.length > 0) {
    const wanted = new Map(
      links.map(({ ref }): [string, RelatedRef] => [fluxKey(ref), ref]),
    )
    const asked = [...wanted]
      .filter(([key]) => key !== fluxKey(rootRef) && !checks.has(key))
      .slice(0, FLUX_LIMIT - checks.size)
    const results = await settleLimited(
      asked.map(
        ([, ref]) =>
          () =>
            readOne(ref),
      ),
    )
    asked.forEach(([key], at) => {
      const result = results[at]
      checks.set(
        key,
        result.status === "fulfilled"
          ? result.value
          : { state: "unknown", reason: errorMessage(result.reason) },
      )
    })
    links = links.flatMap(({ ref, readyExpr }) => {
      const key = fluxKey(ref)
      const check = checks.get(key)
      // Following past a dependency whose readiness is decided by readyExpr does not tell whether
      // it is ready.
      if (readyExpr || followed.has(key) || check?.state !== "found") return []
      followed.add(key)
      return expands(check.object, ref) ? upstreamOf(check.object, ref) : []
    })
  }
  return checks
}

// Where a Flux Kustomization or HelmRelease is stuck: the source, the chart or a dependency. null
// for other kinds. Reads when the section is opened, and re-reads only once when the opened
// resource changes status.
export function useFluxChain(context: DetailContext) {
  const { target, object, live, reconnects, refusals, isOpen, brief } = context
  const { kind, namespace, name } = target
  const shown = isFluxKind(kind) && object !== null
  const rootRef = useMemo(
    () => ({ group: kind.group, kind: kind.kind, namespace, name }),
    [kind.group, kind.kind, namespace, name],
  )
  const stamp = shown ? fluxStamp(object) : ""
  // Does not read while waiting for the list of kinds (it would be mistaken for a missing kind).
  const waiting = context.kindList.unread && !context.kindList.error
  const chain = useRead(
    shown && !waiting && isOpen("flux", true)
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          stamp,
          checks: await readChecks(context, object, rootRef),
        })
      : null,
    {
      key: JSON.stringify([context.connectionId, fluxKey(rootRef)]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const { value, loading, stopped, refresh } = chain
  const fresh = value?.stamp === stamp
  // Requests only once for the same marker.
  const asked = useRef("")
  useEffect(() => {
    if (!value || fresh || loading || stopped || asked.current === stamp) return
    asked.current = stamp
    refresh()
  }, [value, fresh, loading, stopped, stamp, refresh])

  if (!shown) return null
  const release =
    kind.group === FLUX_HELM_RELEASE.group ? helmReleaseTarget(object) : null
  const checks = new Map(
    [...(value?.checks ?? [])].map(([key, check]) => [
      key,
      check.state === "unknown"
        ? { ...check, reason: brief(check.reason) }
        : check,
    ]),
  )
  return {
    chain: value && fluxChain(object, rootRef, checks),
    // Function that opens the release a HelmRelease creates, or the reason its location cannot be
    // determined. null for a Kustomization.
    release:
      release &&
      ("reason" in release
        ? release
        : {
            open: () => context.openTool({ kind: "helm-release", ...release }),
          }),
    loading,
    readAt: chain.readAt,
    error: brief(chain.error),
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

export type FluxChainValue = NonNullable<ReturnType<typeof useFluxChain>>
