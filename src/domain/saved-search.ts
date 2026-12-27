import {
  mentionsNamespace,
  namespaceItems,
  parseQuery,
  splitPrefix,
  withTerm,
} from "@/domain/search-query"
import type { SavedSearch } from "@/domain/settings"

// The text when recalling a saved search. If the saved one has no namespace=, keep the current
// namespace= term (removing it would read all namespaces, which is rejected for users with
// permission only in a namespace).
export function applySavedSearch(query: string, current: string): string {
  const kept = mentionsNamespace(parseQuery(query))
    ? []
    : namespaceItems(current)
  // The trailing space makes it read as complete.
  return kept.reduce((text, term) => withTerm(text, term), `${query} `)
}

// Whether there are no conditions besides kind and namespace and no word being typed (empty, or
// still the default kind=).
export const isPlainSearch = (text: string) =>
  splitPrefix(text).rest === "" && (text === "" || /\s$/.test(text))

// Whether search text may be remembered in the settings file for the next launch. kubectl commands
// and tokens are not kept.
export const isRememberable = (text: string) =>
  !/(^|[\s;&|=])kubectl\s+\S|--(token|password)\b/.test(text)

// Replaces in the same position if the name exists, otherwise appends.
export function saveSearch(
  list: readonly SavedSearch[],
  saved: SavedSearch,
): SavedSearch[] {
  return list.some(({ name }) => name === saved.name)
    ? list.map((entry) => (entry.name === saved.name ? saved : entry))
    : [...list, saved]
}

// Renames. Not to an empty name or a name another search uses.
export function renameSearch(
  list: SavedSearch[],
  from: string,
  to: string,
): SavedSearch[] {
  return to === "" || list.some(({ name }) => name === to)
    ? list
    : list.map((entry) =>
        entry.name === from ? { ...entry, name: to } : entry,
      )
}

export const removeSearch = (
  list: readonly SavedSearch[],
  removed: string,
): SavedSearch[] => list.filter(({ name }) => name !== removed)
