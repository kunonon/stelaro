import { useState } from "react"
import {
  objectReader,
  readListed,
  readOwner,
} from "@/adapter/in/hooks/object-reader"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { DISRUPTION_BUDGET } from "@/domain/applied"
import { labelDifferenceNote } from "@/domain/label-differences"
import { uidOf } from "@/domain/overview"
import { controllerOf } from "@/domain/owners"
import {
  type OwnerRead,
  REMOVAL_BUDGET_FIELDS,
  REMOVAL_OWNER_FIELDS,
  REMOVAL_POD_FIELDS,
  REMOVAL_SERVICE_FIELDS,
  recreationText,
  removalNotes,
} from "@/domain/pod-removal"
import type { Listed } from "@/domain/read-note"
import { POD_KIND, SERVICE_KIND } from "@/domain/resource"

const shortened = (list: Listed, brief: (reason: string) => string) => ({
  ...list,
  error: list.error && brief(list.error),
})

// What happens if the open Pod is deleted. Only while asking, reads the owner, Services,
// PodDisruptionBudgets and Pods of the same namespace once each, every time it is asked. Until
// reading finishes, returns what is known from the object alone.
export function usePodRemoval(context: DetailContext, asking: boolean) {
  const { target, object, active, brief } = context
  // Number advanced on every ask. Values from the previous ask are not shown.
  const [opening, setOpening] = useState({ asking, round: 0 })
  if (opening.asking !== asking)
    setOpening({ asking, round: opening.round + (asking ? 1 : 0) })
  const reader = objectReader(context)
  const namespace = target.namespace ?? ""
  const owner = controllerOf(object)
  const read = useRead(
    asking && object !== null
      ? async () => {
          const [found, services, budgets, pods] = await Promise.all([
            owner &&
              readOwner(
                context,
                reader,
                owner,
                namespace,
                REMOVAL_OWNER_FIELDS,
              ),
            reader.many(SERVICE_KIND, {
              namespace,
              fields: REMOVAL_SERVICE_FIELDS,
            }),
            readListed(context, reader, DISRUPTION_BUDGET, {
              namespace,
              fields: REMOVAL_BUDGET_FIELDS,
            }),
            reader.many(POD_KIND, { namespace, fields: REMOVAL_POD_FIELDS }),
          ])
          const ownerRead: OwnerRead =
            found?.state === "found" || found?.state === "missing"
              ? found
              : found?.state === "unknown"
                ? { state: "unknown", reason: brief(found.reason) }
                : { state: "checking" }
          return {
            kind: "read" as const,
            readAt: Date.now(),
            owner: ownerRead,
            reads: {
              services: shortened(services, brief),
              budgets: shortened(budgets, brief),
              pods: shortened(pods, brief),
            },
          }
        }
      : null,
    {
      key: JSON.stringify([context.connectionId, uidOf(object), opening.round]),
      every: "open",
      active,
    },
  )
  const { value } = read
  const labels = value && labelDifferenceNote(object, value.reads.pods)
  return {
    checking: value === null,
    recreation: recreationText(object, value?.owner ?? { state: "checking" }),
    // These are clues to tell which Pod is being deleted, so they are shown before the impact.
    notes: value
      ? [...(labels ? [labels] : []), ...removalNotes([object], value.reads)]
      : [],
  }
}
