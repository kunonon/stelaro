// Collects missing permissions from the 403s left in operation records. Response bodies are not
// recorded, so whether authorization or admission refused cannot be determined. Whether it is still
// not allowed is confirmed by the UI asking the API server.
import type { AccessQuestion } from "@/domain/access"
import {
  type Operation,
  operationState,
  type RequestInfo,
} from "@/domain/operation"

// Requests needing the same permission, grouped. Split per connection so as not to mix different
// clusters of the same name, or different users of the same cluster.
export interface MissingPermission {
  key: string
  connectionId: string
  context: string
  // API server URL.
  server: string
  // name is set only when the refused target is a single name.
  question: AccessQuestion
  // Names of the refused targets. May be empty for list and create.
  names: string[]
  // Whether all the refused requests were limited to a name.
  named: boolean
  count: number
  // The grouped requests and the newest record among them. When found to be allowed, everything up
  // to here is considered settled.
  requests: Record<string, number>
}

// Requests found to be allowed, and the ID of the newest record at that time. Old 403s remaining in
// the records are no longer counted.
export type Settled = ReadonlyMap<string, number>

const questionOf = ({
  verb,
  group,
  resource,
  subresource,
  namespace,
  name,
}: RequestInfo): AccessQuestion => ({
  verb,
  group,
  resource,
  ...(subresource && { subresource }),
  ...(name && { name }),
  // The API server checks operations on a Namespace itself as operations within that namespace.
  namespace:
    namespace ?? (group === "" && resource === "namespaces" ? name : null),
})

const groupKey = (
  connectionId: string,
  { verb, group, resource, subresource, namespace }: AccessQuestion,
) =>
  JSON.stringify([connectionId, group, resource, subresource, verb, namespace])

const serverOf = (target: string) =>
  /^(.*?)\/apis?\//.exec(target)?.[1] ?? target

// Of the requests to the API server, those whose target and connection are known. Excludes
// permission queries themselves.
function* requestsIn(operations: readonly Operation[]) {
  for (const operation of operations) {
    const { request, connectionId, status, purpose } = operation
    if (!request || connectionId === null || status === null) continue
    // Even if a tool behind the MCP server is refused, the user's operations do not need that
    // permission.
    if (purpose === "review" || purpose === "mcp") continue
    const question = questionOf(request)
    const group = groupKey(connectionId, question)
    yield {
      operation,
      connectionId,
      question,
      group,
      key: JSON.stringify([group, question.name ?? ""]),
      // 403s treated as expected (such as a list when watch is unavailable) are no trouble.
      refused: status === 403 && operation.expected === null,
      worked: status < 400 && operationState(operation) !== "failed",
    }
  }
}

// Adds those where the same request succeeded after being refused. Success records are pushed out
// first, so they are remembered when found. Returns the same value if nothing increases.
export function settleWorked(
  known: Settled,
  operations: readonly Operation[],
): Settled {
  const refused = new Set<string>()
  const found = new Map<string, number>()
  for (const { operation, key, refused: denied, worked } of requestsIn(
    operations,
  )) {
    if (denied) refused.add(key)
    else if (worked && refused.has(key)) found.set(key, operation.id)
  }
  const fresh = [...found].filter(([key, id]) => id > (known.get(key) ?? -1))
  return fresh.length === 0 ? known : new Map([...known, ...fresh])
}

// Missing permissions, most recently refused first.
export function missingPermissions(
  operations: readonly Operation[],
  settled: Settled,
): MissingPermission[] {
  const groups = new Map<string, MissingPermission>()
  for (const entry of requestsIn(operations)) {
    const { operation, connectionId, question, group, key } = entry
    if (!entry.refused || operation.id <= (settled.get(key) ?? -1)) continue
    const { name, ...rest } = question
    const known = groups.get(group)
    const names = [
      ...new Set([...(known?.names ?? []), ...(name ? [name] : [])]),
    ]
    // If requests without a name (list, create) were also refused, asks without limiting the name.
    const named = name !== undefined && (known?.named ?? true)
    groups.delete(group)
    groups.set(group, {
      key: group,
      connectionId,
      context: operation.context ?? "",
      server: serverOf(operation.target),
      question: named && names.length === 1 ? question : rest,
      names,
      named,
      count: (known?.count ?? 0) + 1,
      requests: { ...known?.requests, [key]: operation.id },
    })
  }
  return [...groups.values()].reverse()
}
