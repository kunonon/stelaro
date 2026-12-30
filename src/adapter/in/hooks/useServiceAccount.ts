import { useMemo } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  cloudIdentityLines,
  SERVICE_ACCOUNT_FIELDS,
  serviceAccountOf,
} from "@/domain/cloud-identity"
import { uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND, SERVICE_ACCOUNT_KIND } from "@/domain/resource"

export interface ServiceAccountSection {
  // The ServiceAccount read. null if not read yet or unreadable.
  account: unknown
  // Values of Cloud identity in Details. Empty if neither specified nor configured.
  lines: string[]
  // Reason the ServiceAccount could not be read.
  error: string
  refresh: () => void
}

// The Pod's ServiceAccount. Reads one while Details or the comparison with the template is open, to
// compare the cloud role specification with the Pod's settings. Read even in clusters without the
// specification (without reading, one cannot tell that there is a specification but it is not in
// the Pod).
export function useServiceAccount({
  api,
  connectionId,
  target: { kind, namespace },
  object,
  live,
  reconnects,
  refusals,
  isOpen,
  brief,
}: DetailContext): ServiceAccountSection | null {
  const isPod = isSameKind(kind, POD_KIND) && object !== null
  const name = serviceAccountOf(object)
  const wanted =
    isPod &&
    namespace !== null &&
    (isOpen("details", true) || isOpen("template-diff"))
  const { value, loading, error, refresh } = useRead(
    wanted
      ? () =>
          heldRefusals(refusals, reconnects)(
            `get ServiceAccount ${namespace} ${name} for pods`,
            () =>
              api.readObject(
                connectionId,
                { kind: SERVICE_ACCOUNT_KIND, namespace, name },
                SERVICE_ACCOUNT_FIELDS,
              ),
          )
      : null,
    {
      key: JSON.stringify([connectionId, namespace, name, uidOf(object)]),
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  const account = value?.object ?? null
  // Does not write that there is no specification before reading finishes.
  const settled = value !== null || error !== ""
  const lines = useMemo(
    () => (isPod && settled ? cloudIdentityLines(object, account) : []),
    [isPod, settled, object, account],
  )
  return isPod
    ? {
        account,
        lines,
        error: loading ? "" : brief(error),
        refresh: () => {
          refusals.clear()
          refresh()
        },
      }
    : null
}
