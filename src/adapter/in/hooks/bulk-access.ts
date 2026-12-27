import type { AccessMemory } from "@/adapter/in/hooks/access-memory"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import {
  type AccessNeed,
  answerOf,
  deniedText,
  type OwnRules,
  questionOn,
} from "@/domain/access"
import type { BulkItem } from "@/domain/bulk-change"

// ponytail: the number of namespaces whose permissions are checked first. The excess is sent
// unchecked, and the API server returns the reason for rejection.
const NAMESPACES = 20

// Returns a function that looks up, among the targets of a bulk change, the reason for those that
// your own rules show you lack permission for.
// This avoids sending as many requests as there are items that would be rejected for the same
// reason. null when undecidable (send and leave it to the API server).
export async function bulkDenials(
  {
    api,
    connectionId,
    refusals,
    reconnects,
  }: Pick<DetailContext, "connectionId" | "refusals" | "reconnects"> & {
    api: Pick<DetailContext["api"], "ownRules">
  },
  memory: AccessMemory,
  items: readonly BulkItem[],
  need: AccessNeed,
): Promise<(item: BulkItem) => string | null> {
  const send = heldRefusals(refusals, reconnects)
  const namespaces = [
    ...new Set(items.map((item) => questionOn(item, need).namespace)),
  ].slice(0, NAMESPACES)
  const rules = new Map<string | null, OwnRules>()
  // The key is the same as the detail pane's (useDetailAccess), so answers are reused
  await settleLimited(
    namespaces.map((namespace) => async () => {
      const outcome = await memory.recall(
        `${reconnects} rules ${namespace ?? ""}`,
        () =>
          send(`own rules ${namespace ?? ""}`, () =>
            api.ownRules(connectionId, namespace),
          ),
      )
      if (outcome.kind === "read") rules.set(namespace, outcome)
    }),
  )
  return (item) => {
    const question = questionOn(item, need)
    const known = rules.get(question.namespace)
    return known && answerOf(known, question) === "denied"
      ? deniedText(question)
      : null
  }
}

// A marker grouping the requests of one operation. It only needs to be unique within the tab.
let batches = 0
export const newBatch = (label: string) => {
  batches += 1
  return { id: `${Date.now()}-${batches}`, label }
}
