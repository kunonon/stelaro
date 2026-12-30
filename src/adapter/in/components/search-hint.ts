import type { QueryHint } from "@/domain/search-query"

// Guidance on the kinds whose annotations could be searched in an all-kinds search. Kinds not
// showing the column do not appear in results even with the same annotation.
export const annotationScopeText = (
  key: string,
  kinds: readonly string[],
): string =>
  `annotation:${key} was searched only in ${kinds.join(", ")}, where its column is shown.`

// Guidance on syntax that may not be read as written. domain/search-query.ts's queryHints decides
// the kind and word.
export function hintText(hint: QueryHint): string {
  switch (hint.type) {
    case "unknown-field":
      return `"${hint.field}" is not a field here, so "${hint.word}" is searched as text.${
        /^[^=<>]+=[^=]/.test(hint.word)
          ? ` To match a label, type label:${hint.word}.`
          : ""
      }`
    case "lowercase-operator":
      return `"${hint.word}" is searched as text. Type ${hint.word.toUpperCase()} to combine.`
    case "unclosed-quote":
      return "The quote is not closed, so the rest of the line is one word."
    case "unreadable-comparison":
      return `"${hint.word}" is ignored. Compare with a number (restarts>5) or a duration (age<15m).`
    case "hidden-annotation":
      return `"annotation:${hint.key}" is searched as text here. It can be searched only while its column is shown. Add it in Display > Add label column.`
    case "invalid-label":
      return `"${hint.label}" is not a valid label, so nothing matches it.`
  }
}
