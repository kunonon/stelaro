// Field aliases. A Map is used so that Object.prototype names such as constructor are not picked up
// as aliases.
const ALIASES = new Map([["ns", "namespace"]])

// Turns a search field name into the form used for comparison. The column name "Up-to-date" becomes
// uptodate.
export function fieldKey(name: string): string {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "")
  return ALIASES.get(key) ?? key
}
