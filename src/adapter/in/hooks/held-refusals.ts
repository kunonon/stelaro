import { errorMessage } from "@/domain/error-text"
import { NOT_RETRIED } from "@/domain/read-note"
import { kindKey, type ResourceKind } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

type Refused = Extract<ReadOutcome<unknown>, { kind: "refused" }>

const refuse = (error: string, code: number | null): Refused => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})

// The function that sends a request. what is what is being read (including the target's name).
export type Send = <T>(
  what: string,
  go: () => Promise<ReadOutcome<T>>,
) => Promise<ReadOutcome<T>>

// Rejections also become reasons, so that one failure does not discard other results
export const sendAlways: Send = async (_, go) => {
  try {
    return await go()
  } catch (cause) {
    return refuse(errorMessage(cause), null)
  }
}

// The memory key. Used to erase the memory of just one target.
export const heldKey = (reconnects: number, what: string) =>
  `${reconnects} ${what}`

// The remembered rejection reason. null if not remembered. Used to disable operations known to be
// pointless to send.
export const heldRefusal = (
  refusals: Map<string, string>,
  reconnects: number,
  what: string,
): string | null => refusals.get(heldKey(reconnects, what)) ?? null

// Remembers reads rejected for lack of permission (403), including the target's name, and does not
// resend to the same target (so as not to pile failures into the Operation Log). The memory goes
// unused after a reconnect and is erased by a section's refresh (refusals.clear()).
// It is not reused for targets with other names, because the name appears in the reason text and
// some permissions allow only certain names with resourceNames.
// Not used for reads that happen only when the user presses (pressing would not send).
export const heldRefusals =
  (refusals: Map<string, string>, reconnects: number): Send =>
  async (what, go) => {
    const key = heldKey(reconnects, what)
    const known = refusals.get(key)
    // Nothing was sent, so do not make it look like it was just read and rejected
    if (known !== undefined) return refuse(`${known}. ${NOT_RETRIED}`, 403)
    const outcome = await sendAlways(what, go)
    if (outcome.kind === "refused" && outcome.code === 403)
      refusals.set(key, outcome.error)
    return outcome
  }

// The what of a list in a namespace. Whether it is rejected depends only on the kind and namespace,
// so the memory is reused even with different fields or selectors.
export const listOf = (kind: ResourceKind, namespace: string) =>
  `list ${kindKey(kind)} ${namespace}`
