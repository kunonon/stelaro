// Rules for temporary Pods the app creates. Creating, waiting and cleanup are in Rust's
// temporary_pod.rs.

// The mark the app put on. The value is the purpose (TemporaryPurpose). Others can add it too, so
// it alone does not show the app made it (decide by uid). Same as Rust's TEMPORARY_LABEL.
export const TEMPORARY_LABEL = "stelaro.kunonon.github.io/temporary"

// Purposes: a copy for investigation, a temporary Pod, a Pod to examine a Node, and a trial of a
// template being edited.
export const TEMPORARY_PURPOSES = [
  "debug-copy",
  "run",
  "node-shell",
  "trial",
] as const
export type TemporaryPurpose = (typeof TEMPORARY_PURPOSES)[number]

export const isTemporaryPurpose = (value: unknown): value is TemporaryPurpose =>
  TEMPORARY_PURPOSES.some((purpose) => purpose === value)

// How a terminal ended. user closed it, exited means the command finished, failed means the
// connection dropped or could not be made.
export type TerminalEnd = "user" | "exited" | "failed"

// Whether to delete the connected Pod when the terminal ends. Deleting on a dropped connection
// prevents reconnecting. Deleting when a temporary Pod's command finishes would make logs
// unreadable. Node examining Pods touch the Node, so are not kept.
export const endsPod = (purpose: TemporaryPurpose, by: TerminalEnd): boolean =>
  (by === "user" && (purpose === "run" || purpose === "node-shell")) ||
  (by === "exited" && purpose === "node-shell")

// Whether Rust deletes it when switched to Read-only. Same rules as Rust's
// TemporaryPurpose::deleted_on.
export const stopsOnReadOnly = (purpose: TemporaryPurpose): boolean =>
  purpose === "node-shell"

// Deadline (8 hours) so it does not keep running if the app crashes. It stops after that, but the
// Pod remains until deleted.
export const TEMPORARY_POD_SECONDS = 8 * 60 * 60

// Maximum deadline (24 hours). Same as Rust's DEADLINE_LIMIT_SECONDS.
export const TEMPORARY_POD_LIMIT_SECONDS = 24 * 60 * 60

// A command that only waits. TERM ends it at once, so deletion does not wait for the grace period.
export const WAIT_COMMAND: readonly string[] = [
  "sh",
  "-c",
  "trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done",
]

const NAME_LIMIT = 63

// "original name-purpose-5 characters". It also becomes the host name, so at most 63 characters;
// shorten the original name if long.
export function temporaryPodName(
  base: string,
  purpose: string,
  suffix: string,
): string {
  const tail = `-${purpose}-${suffix}`
  const head = base
    .slice(0, NAME_LIMIT - tail.length)
    .replace(/[^a-z0-9]+$/, "")
  return `${head}${tail}`
}

const LETTERS = "bcdfghjklmnpqrstvwxz2456789"

// The 5 characters appended to the name.
export const nameSuffix = (random: () => number = Math.random): string =>
  Array.from(
    { length: 5 },
    () => LETTERS[Math.floor(random() * LETTERS.length)],
  ).join("")
