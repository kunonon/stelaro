import type { LogViewProps } from "@/adapter/in/components/LogView"

// A test value for the reading mode choice. Following from the tail, with no previous run.
export const readingOf = (
  overrides: Partial<LogViewProps["reading"]> = {},
): LogViewProps["reading"] => ({
  value: "latest",
  previousAvailable: false,
  canRead: true,
  onChange: () => {},
  onRead: () => {},
  ...overrides,
})
