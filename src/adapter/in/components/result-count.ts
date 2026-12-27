import type { ResourceTable } from "@/domain/resource"

const number = (count: number) => count.toLocaleString("en-US")
const items = (count: number) =>
  `${number(count)} item${count === 1 ? "" : "s"}`

// The count text of the list heading. The same text is used to announce the search count.
// totalCount is the count before the search filter; null if not filtering.
// cappedIn is the namespaces cut off at the limit when several were read.
// served is whether the list was read with the search condition passed to the API server. If
// nothing else filters and all was read, "60 of 60" is not written.
export function listCountText(
  { rows, truncated }: Pick<ResourceTable, "rows" | "truncated">,
  totalCount: number | null,
  cappedIn: readonly string[] = [],
  served = false,
): string {
  if (served && !truncated && totalCount === rows.length)
    return items(totalCount)
  // The count includes fully read namespaces, so it does not say first
  if (truncated && cappedIn.length > 0)
    return totalCount === null
      ? `${items(rows.length)} read`
      : `${number(rows.length)} of ${items(totalCount)} read`
  // When filtering a list cut off at the limit, make clear that only the first part was searched
  if (totalCount !== null)
    return `${number(rows.length)} of ${truncated ? "the first " : ""}${items(totalCount)}`
  return `${truncated ? "first " : ""}${items(rows.length)}`
}

// The count text of the heading of all-kinds search results. The same text is used for
// announcements.
export const matchCountText = (count: number) =>
  count === 1 ? "1 match" : `${number(count)} matches`
