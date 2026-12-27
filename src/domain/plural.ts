// Returns text matching the singular or plural to the count. The plural is for words that just add
// s to the singular.
export function plural(count: number, singular: string): string {
  return `${count.toLocaleString("en-US")} ${singular}${count === 1 ? "" : "s"}`
}
