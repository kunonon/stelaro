import { fieldKey } from "@/domain/field-key"
import type { ParsedReference } from "@/domain/reference"
import type { ResourceKind, ResourceTable } from "@/domain/resource"
import {
  addNamespace,
  formatLabel,
  formatTerm,
  scopedKindRange,
  withKind,
  writtenKind,
} from "@/domain/search-query"

// Fixed fields (namespace=, kind=, name:, label:). The UI decides their on-screen names (display
// names live in adapter/in).
export type SuggestionField =
  | "namespace"
  | "kind"
  | "name"
  | "label"
  | "deleting"

// What to do when chosen besides inserting text. The UI passes completions to SearchBar's lead, and
// choosing one comes back via onCommand.
export type SuggestionCommand =
  | { type: "ip-owner"; ip: string }
  // Opens the pasted reference in the tab tabId.
  | { type: "open"; tabId: string; reference: ParsedReference }
  // Recalls a saved search. query is the search text after recalling.
  | { type: "apply-saved"; query: string }
  | { type: "save-search" }
  | { type: "manage-searches" }

// One search box completion. Choosing it sets the search box string to text and the cursor to
// cursor. label is the completion's name. Namespaces, kind display names, column names, column
// values and connectives (OR, NOT and so on) are shown as is. Fixed fields return { field }, and
// the UI decides the name.
export interface Suggestion {
  label: string | { field: SuggestionField }
  text: string
  cursor: number
  command?: SuggestionCommand
}

// A candidate field to filter by. key is used to judge whether text typed mid-word is a prefix
// match (not shown).
interface FieldSuggestion {
  key: string
  suggestion: Suggestion
}

// The completion heading. Column value completions use the column name (table contents) as the
// heading. Others return only the heading type, and the UI decides the name.
export type SuggestionHeading =
  // open opens the pasted reference; search searches for the text as is.
  | {
      type:
        | "narrow"
        | "combine"
        | "namespace"
        | "kind"
        | "label"
        | "owner"
        | "open"
        | "search"
        // Saved searches, and namespaces whose rows were read before.
        | "saved"
        | "used-namespace"
    }
  | { type: "column"; column: string }
  // Label values of that key.
  | { type: "label-value"; key: string }

export interface SuggestionGroup {
  heading: SuggestionHeading
  items: Suggestion[]
  // The number of completions not shown. The user types to narrow.
  more: number
}

// The values completions are built from.
export interface SuggestSource {
  namespaces: readonly string[]
  // Namespaces whose rows were read before. Passed only for connections that cannot list
  // Namespaces, and shown under a separate heading.
  usedNamespaces?: readonly string[]
  kinds: readonly ResourceKind[]
  // Column names that can be fields (columns of the table being searched, including -o wide
  // columns).
  columns: readonly string[]
  // Values appearing in the column. Empty for standard columns with too many values.
  valuesOf: (column: string) => readonly string[]
  // Label keys on the read rows, and values of a key, ordered by how many rows have them. Both
  // count every row, so call only when label: is typed.
  labelKeys?: () => readonly string[]
  labelValues?: (key: string) => readonly string[]
}

// The number of completions under one heading.
const MAX_ITEMS = 20
// The number of fields offered. All-kinds search has dozens of columns, so only the first ones (in
// many kinds) are offered.
const MAX_FIELDS = 12

// Columns not offered. namespace and name have their own fields, and Age values keep changing.
const HIDDEN_COLUMNS = ["namespace", "name", "age"]

// Values appearing in the column (no duplicates). Columns with more than limit values are useless
// to choose from, so empty. -o wide columns (Node, IP and so on) are returned even with many
// values, so a name can be typed to choose.
export function distinctValues(
  tables: readonly ResourceTable[],
  column: string,
  limit = 30,
): string[] {
  const key = fieldKey(column)
  const values = new Set<string>()
  for (const table of tables) {
    const named = (name: string) => fieldKey(name) === key
    const at = table.columns.findIndex(named)
    const wide = at < 0 ? (table.wideColumns ?? []).findIndex(named) : -1
    if (at < 0 && wide < 0) continue
    for (const row of table.rows) {
      const value = at < 0 ? row.wideCells?.[wide] : row.cells[at]
      if (value) values.add(value)
      if (at >= 0 && values.size > limit) return []
    }
  }
  return [...values].sort()
}

// Builds completions for the word being typed at the cursor.
// - with nothing typed, fields to filter by (Namespace, Kind and so on) and ways to combine (OR,
//   NOT)
// - after choosing a field (up to namespace=), that field's values
// - mid-word, fields starting with it and namespaces and kinds containing it
// Each choice shows the next completions, so conditions can be stacked by clicking alone.
export function suggest(
  text: string,
  cursor: number,
  source: SuggestSource,
): SuggestionGroup[] {
  // If there is a quote left open before the cursor, we are inside it. Inside quotes, spaces and
  // parentheses are part of the value, so offer nothing.
  if ((text.slice(0, cursor).match(/"/g)?.length ?? 0) % 2 === 1) return []
  // The word being typed goes back to the space or parenthesis before the cursor.
  let start = cursor
  while (start > 0 && !/[\s()]/.test(text[start - 1])) start -= 1
  const typed = text.slice(start, cursor)
  if (typed.includes('"')) return []
  const negation = typed.startsWith("-") ? "-" : ""
  const word = typed.slice(negation.length)
  // If the cursor is mid-word, choosing also replaces the rest of the word. Before a word (word is
  // empty), the following word stays. If the rest has a quote, advance past the closing quote as
  // tokenize does (to the end if unclosed). Stopping partway breaks quote pairing.
  let end = cursor
  if (word !== "") {
    while (end < text.length && !/[\s()]/.test(text[end])) {
      if (text[end] === '"') {
        const close = text.indexOf('"', end + 1)
        end = close < 0 ? text.length : close + 1
      } else {
        end += 1
      }
    }
  }
  const lead = text.slice(0, start)
  const before = lead + negation
  const after = text.slice(end)

  // When another word follows, insert a space. Without it they join, as in namespace=kind=Pod.
  const gap = /^[^\s)]/.test(after) ? " " : ""
  const item = (label: Suggestion["label"], insert: string): Suggestion => ({
    label,
    text: before + insert + gap + after,
    cursor: before.length + insert.length,
  })
  // After choosing a value, add a space so the next condition can be added.
  const written = (label: string, filled: string) => {
    const insert = after.startsWith(" ") ? filled : `${filled} `
    return {
      label,
      text: before + insert + after,
      cursor: before.length + insert.length,
    }
  }
  const term = (label: string, field: string, value: string) =>
    written(label, formatTerm(field, value))
  const includes = (value: string, part: string) =>
    value.toLowerCase().includes(part.toLowerCase())
  const group = (
    heading: SuggestionHeading,
    items: Suggestion[],
    max = MAX_ITEMS,
  ): SuggestionGroup[] =>
    items.length > 0
      ? [
          {
            heading,
            items: items.slice(0, max),
            more: Math.max(0, items.length - max),
          },
        ]
      : []

  const namespaces = (part: string, names = source.namespaces) =>
    names
      .filter((name) => includes(name, part))
      .map((name) => {
        // If a term already decides the namespace, add to it (choosing repeatedly widens to several
        // namespaces).
        const added = negation === "" ? addNamespace(lead, after, name) : null
        return added ? { label: name, ...added } : term(name, "namespace", name)
      })
  // Names whose rows were read before and are not among current completions.
  const used = (source.usedNamespaces ?? []).filter(
    (name) => !source.namespaces.includes(name),
  )
  const namespaceGroups = (part: string): SuggestionGroup[] => [
    ...group({ type: "namespace" }, namespaces(part)),
    ...group({ type: "used-namespace" }, namespaces(part, used)),
  ]
  // The rest excluding the word being typed (spaces around it collapsed to one). If a term already
  // decides the kind (kind=Pod), a kind completion rewrites it instead of adding. Adding would give
  // kind=Pod kind=Deployment, which shows nothing.
  const others =
    lead + (lead === "" || /\s$/.test(lead) ? after.trimStart() : after)
  const scope = negation === "" ? scopedKindRange(others) : null
  // The kind= value that refers to the chosen kind. The display name if another group has a
  // same-named kind (writtenKind).
  const kindValue = (kind: ResourceKind) => writtenKind(source.kinds, kind)
  const kinds = (part: string) =>
    source.kinds
      .filter((kind) => includes(kind.kind, part) || includes(kind.label, part))
      .map((kind) => {
        if (!scope) return term(kind.label, "kind", kindValue(kind))
        const kindTerm = formatTerm("kind", kindValue(kind))
        let written = withKind(others, kindValue(kind))
        // The cursor stays where typing was. If the rewritten term is before it, shift by the
        // length difference.
        if (scope.end <= start) {
          return {
            label: kind.label,
            text: written,
            cursor: start + written.length - others.length,
          }
        }
        // When the rewritten term is after the typing position, put it after that term. At the
        // start of the term, typed text would go before kind= and break the specification.
        const termEnd = scope.start + kindTerm.length
        if (!/\s/.test(written[termEnd] ?? "")) {
          written = `${written.slice(0, termEnd)} ${written.slice(termEnd)}`
        }
        return {
          label: kind.label,
          text: written,
          cursor: termEnd + 1,
        }
      })
  const columns = source.columns.filter(
    (column) => !HIDDEN_COLUMNS.includes(fieldKey(column)),
  )
  const fields: FieldSuggestion[] = [
    {
      key: "namespace",
      suggestion: item({ field: "namespace" }, "namespace="),
    },
    { key: "kind", suggestion: item({ field: "kind" }, "kind=") },
    { key: "name", suggestion: item({ field: "name" }, "name:") },
    ...(source.labelKeys
      ? [{ key: "label", suggestion: item({ field: "label" }, "label:") }]
      : []),
    {
      key: "deleting",
      suggestion: item({ field: "deleting" }, "deleting="),
    },
    ...columns.map((column) => ({
      key: fieldKey(column),
      suggestion: item(column, `${fieldKey(column)}=`),
    })),
  ]

  // If the value is complete (no other completions), treat a space as typed and offer the next
  // condition. Suggesting the same value again would not move forward.
  const next = () =>
    after.startsWith(" ")
      ? suggest(text, cursor + 1, source)
      : suggest(`${text.slice(0, cursor)} ${after}`, cursor + 1, source)

  // After a field is written, that field's values.
  const split = word.search(/[:=<>]/)
  if (split > 0) {
    // Values compared by magnitude are not picked from column values.
    if (/[<>]/.test(word[split])) return []
    const field = fieldKey(word.slice(0, split))
    const part = word.slice(split + 1)
    if (field === "label") {
      const equal = part.indexOf("=")
      // Choosing a key inserts up to =, then offers values.
      if (equal < 0)
        return group(
          { type: "label" },
          (source.labelKeys?.() ?? [])
            .filter((key) => includes(key, part))
            .map((key) => item(key, `label:${key}=`)),
        )
      const key = part.slice(0, equal)
      const value = part.slice(equal + 1)
      const found = (source.labelValues?.(key) ?? []).filter((entry) =>
        includes(entry, value),
      )
      // An empty value is written label:app="", so label:app= is not yet complete.
      if (
        end === cursor &&
        value !== "" &&
        found.length === 1 &&
        found[0] === value
      )
        return next()
      return group(
        { type: "label-value", key },
        found.map((entry) =>
          written(
            entry === "" ? '""' : entry,
            formatLabel({ key, value: entry }),
          ),
        ),
      )
    }
    const column = columns.find((name) => fieldKey(name) === field)
    // Kind values match what choosing writes (so completeness judgment agrees with the inserted
    // value).
    const values =
      field === "namespace"
        ? [...source.namespaces, ...used]
        : field === "kind"
          ? source.kinds.map(kindValue)
          : field === "deleting"
            ? ["true", "false"]
            : column
              ? source.valuesOf(column)
              : []
    const rest = values.filter((value) => includes(value, part))
    if (
      end === cursor &&
      rest.length === 1 &&
      rest[0].toLowerCase() === part.toLowerCase()
    ) {
      return next()
    }
    if (field === "namespace") {
      return namespaceGroups(part)
    }
    // Kinds are limited in number, so show all.
    if (field === "kind") {
      return group({ type: "kind" }, kinds(part), Number.POSITIVE_INFINITY)
    }
    if (field === "deleting")
      return group(
        { type: "column", column: "deleting" },
        rest.map((value) => term(value, field, value)),
      )
    if (!column) return []
    return group(
      { type: "column", column },
      rest.map((value) => term(value, field, value)),
    )
  }

  if (word === "") {
    // Offer OR only when there is something to connect (preceded by a condition or closing
    // parenthesis). Where nothing is written, or right after operators and opening parentheses,
    // offer only those that negate or group the following condition. Nothing after -.
    const previous = lead.trimEnd()
    const not = item("NOT", "NOT ")
    const open = item("(", "(")
    const combine =
      negation !== ""
        ? []
        : previous === ""
          ? [not]
          : /(?:^|[\s(])(?:AND|OR|NOT)$|\($/.test(previous)
            ? [not, open]
            : [item("OR", "OR "), not, open]
    return [
      ...group(
        { type: "narrow" },
        // deleting is rarely used, so it is not offered when nothing is typed.
        fields
          .filter((field) => field.key !== "deleting")
          .map((field) => field.suggestion),
        MAX_FIELDS,
      ),
      ...group({ type: "combine" }, combine),
    ]
  }

  // Mid-word: fields starting with it, and namespaces and kinds containing it. Lower-case and / or
  // / not are searched as plain text, so offer them first to pick if a connective is wanted.
  const operators = group(
    { type: "combine" },
    [item("AND", "AND "), item("OR", "OR "), item("NOT", "NOT ")].filter(
      (operator) => operator.label === word.toUpperCase(),
    ),
  )
  return [
    ...operators,
    ...group(
      { type: "narrow" },
      fields
        .filter(
          (field) =>
            field.key.startsWith(fieldKey(word)) && fieldKey(word) !== "",
        )
        .map((field) => field.suggestion),
    ),
    ...namespaceGroups(word),
    ...group({ type: "kind" }, kinds(word)),
  ]
}
