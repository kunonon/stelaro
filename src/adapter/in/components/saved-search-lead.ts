import { applySavedSearch, isPlainSearch } from "@/domain/saved-search"
import { parseQuery, splitPrefix } from "@/domain/search-query"
import type { Suggestion, SuggestionGroup } from "@/domain/search-suggest"
import type { SavedSearch } from "@/domain/settings"

// Saved search candidates. For a search without conditions (empty or the default kind=) they go
// first; with conditions, a save entry appears at the end.
export function savedSearchGroups(
  text: string,
  saved: readonly SavedSearch[],
): { lead: SuggestionGroup[]; tail: SuggestionGroup[] } {
  const keeping = { text, cursor: text.length }
  const manage: Suggestion[] =
    saved.length === 0
      ? []
      : [
          {
            ...keeping,
            label: "Manage saved searches…",
            command: { type: "manage-searches" },
          },
        ]
  const group = (items: Suggestion[]): SuggestionGroup[] =>
    items.length === 0 ? [] : [{ heading: { type: "saved" }, items, more: 0 }]

  if (isPlainSearch(text)) {
    const items = saved.map(({ name, query }): Suggestion => {
      const next = applySavedSearch(query, text)
      return {
        label: name,
        text: next,
        cursor: next.length,
        command: { type: "apply-saved", query: next },
      }
    })
    return { lead: group([...items, ...manage]), tail: [] }
  }
  // When there is no condition yet (still typing a namespace= value, for example), there is nothing
  // to save
  if (parseQuery(splitPrefix(text).rest).type === "all")
    return { lead: [], tail: [] }
  return {
    lead: [],
    tail: group([
      {
        ...keeping,
        label: "Save this search…",
        command: { type: "save-search" },
      },
      ...manage,
    ]),
  }
}
