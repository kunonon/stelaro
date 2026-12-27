// Kubernetes objects arrive as untyped JSON. Helpers to safely read missing or wrongly shaped
// values as empty values.
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
export const record = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {}
export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []
export const text = (value: unknown): string =>
  typeof value === "string" ? value : ""
export const texts = (value: unknown): string[] =>
  list(value)
    .map(text)
    .filter((entry) => entry !== "")
