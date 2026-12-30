import { listedKind } from "@/adapter/in/hooks/listed-kind"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { ResourceKind } from "@/domain/resource"

export interface Offered {
  // Same order as wanted. null for kinds the cluster does not have.
  kinds: (ResourceKind | null)[]
  // Why the kind list or that group could not be read. In this case, do not write "none".
  error: string
}

// The kind list for sections shown only when an API exists. null if none of wanted exists.
// Also null while the list has not been read yet (to avoid showing then removing). Versions are
// those of the cluster's list.
export function offeredKinds(
  { kinds, kindList }: Pick<DetailContext, "kinds" | "kindList">,
  wanted: readonly { group: string; kind: string }[],
): Offered | null {
  const found = wanted.map((one) => listedKind(kinds, kindList, one))
  const error = found.find(({ error, absent }) => error && !absent)?.error ?? ""
  return error || found.some(({ kind }) => kind)
    ? { kinds: found.map(({ kind }) => kind), error }
    : null
}
