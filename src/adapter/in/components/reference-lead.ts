import {
  type ParsedReference,
  type ResolvedReference,
  resolveReference,
} from "@/domain/reference"
import type { ResourceKind } from "@/domain/resource"
import type { SuggestionGroup } from "@/domain/search-suggest"

// A tab that can open a reference (a tab of a connected cluster)
export interface OpenTarget {
  tabId: string
  title: string
  context: string
  server: string
}

function labelOf(found: ResolvedReference): string {
  if (found.type === "open") {
    const { kind, namespace, name } = found.ref
    return `Open ${kind.kind} ${name}${namespace ? ` in ${namespace}` : ""}`
  }
  const what = found.kind ? `${found.kind.kind} ${found.name}` : found.name
  return `Find ${what}${found.namespaces.length > 0 ? ` in ${found.namespaces.join(", ")}` : ""}`
}

// What the user should check about the connection target. null if none.
function noteOf(
  { server, context, connection }: ParsedReference,
  matched: boolean,
): string | null {
  if (!matched)
    return `No open tab uses ${server ?? `the context ${context}`}. Choose where to open it.`
  return connection.length > 0
    ? `This command sets ${connection.join(" and ")}. Check that the tab is connected to the same cluster.`
    : null
}

// The group shown first among candidates for a pasted reference. If the reference has an API server
// URL or context name, only tabs with the same one are candidates.
// Otherwise, the user picks from connected tabs without connecting. null if no candidate is
// possible.
// matched is whether the candidates match the reference's connection target. note is the text shown
// with the candidates.
export function referenceLead({
  reference,
  kinds,
  namespaces,
  tabId,
  targets,
  after,
}: {
  reference: ParsedReference
  kinds: readonly ResourceKind[]
  // The namespace= term of the search box
  namespaces: readonly string[]
  // This tab
  tabId: string
  targets: readonly OpenTarget[]
  // The search box text after a candidate is chosen
  after: string
}): { group: SuggestionGroup; matched: boolean; note: string | null } | null {
  const found = resolveReference(reference, kinds, namespaces)
  if (!found) return null
  const label = labelOf(found)
  const { server, context } = reference
  const own = targets.filter((target) => target.tabId === tabId)
  const matching =
    server === null && context === null
      ? own
      : [...own, ...targets.filter((target) => target.tabId !== tabId)].filter(
          (target) =>
            server === null
              ? target.context === context
              : target.server === server,
        )
  const matched = matching.length > 0
  return {
    group: {
      heading: { type: "open" },
      items: (matched ? matching : targets).map((target) => ({
        // A candidate that opens in this tab gets no tab name. When no tab matches the target, each
        // gets one so the user can choose.
        label:
          target.tabId === tabId && matched
            ? label
            : `${label} (tab: ${target.title})`,
        text: after,
        cursor: after.length,
        command: { type: "open", tabId: target.tabId, reference },
      })),
      more: 0,
    },
    matched,
    note: noteOf(reference, matched),
  }
}
