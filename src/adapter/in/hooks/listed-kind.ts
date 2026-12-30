import {
  type KindListState,
  kindReadError,
} from "@/adapter/in/hooks/useManagedBy"
import type { ResourceKind } from "@/domain/resource"

// A kind looked up from the cluster's kind list. waiting means waiting for the list, error is why
// it could not be looked up, absent means the list was read and does not include it.
export function listedKind(
  kinds: readonly ResourceKind[],
  kindList: KindListState,
  wanted: { group: string; kind: string },
): {
  kind: ResourceKind | null
  waiting: boolean
  absent: boolean
  error: string
} {
  const kind =
    kinds.find(
      ({ group, kind }) => group === wanted.group && kind === wanted.kind,
    ) ?? null
  const waiting = !kind && kindList.unread && !kindList.error
  const unread = kind || waiting ? "" : kindReadError(kindList, wanted.group)
  return {
    kind,
    waiting,
    absent: unread === null,
    error: unread ?? `the cluster does not list the kind ${wanted.kind}`,
  }
}
