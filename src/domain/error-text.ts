// When a terminal or port-forward connection drops, Rust (connect_failure.rs) appends the original
// sentence on the line after the readable one. An API server sentence can also have a "Details:"
// line, so it is split only when it follows this sentence.
const DETAILS =
  /(The connection to the cluster closed unexpectedly)\nDetails: ([\s\S]*)$/

// The original sentence of the dropped connection. Empty if none is attached.
export const errorDetails = (error: string): string =>
  DETAILS.exec(error)?.[2] ?? ""

// Turns the cause of a failure into a string, removing the "Error: " added when an Error is passed.
// Use this where the output has a prefix, as in "Upload failed: …" (lowercase after the colon reads
// naturally).
export function errorMessage(cause: unknown): string {
  return (
    String(cause)
      .replace(DETAILS, "$1")
      .replace(/^Error: /, "")
      // When the authorizer returns no reason, the API server sentence ends with a colon.
      .replace(/ is forbidden:\s*$/, " is forbidden")
  )
}

// A sentence that starts with a field path, such as spec.data or items[0].
const FIELD_PATH = /^[a-z][\w-]*[.[]\S/

// Turns the cause of a failure into a sentence shown on its own as a warning without a prefix. Rust
// commands reject with string sentences that start in lowercase, while TS sentences start in
// uppercase, so the first letter is made consistent. A sentence that starts with a field path is
// left as is (YAML keys are case-sensitive).
export function errorText(cause: unknown): string {
  const text = errorMessage(cause)
  if (FIELD_PATH.test(text)) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}
