import type { Settings } from "@/domain/settings"

// Where (such as `theme`) a settings file field was not accepted, and why.
export interface SettingsIssue {
  path: string
  message: string
}

// Why the settings file could not be read. The settings file can be edited by hand, so unreadable
// content is not filled with defaults and overwritten. Either read it whole or reject it whole with
// a reason.
export type SettingsFileFailure =
  // Not readable as JSON.
  | { reason: "invalid-json" }
  // JSON but not an object, or schemaVersion is missing, not a string, or not readable as a numeric
  // version (0.4.0 and so on).
  | { reason: "not-settings" }
  // Older than the oldest readable version.
  | { reason: "unsupported-version"; version: string }
  // Written by a newer version than this app. Rejected so an old app does not overwrite and lose
  // fields.
  | { reason: "newer-version"; version: string }
  // A migration step failed.
  | { reason: "migration-failed"; version: string }
  // A field is missing, has the wrong type or an unaccepted value.
  | { reason: "invalid-fields"; issues: readonly SettingsIssue[] }

function failureMessage(failure: SettingsFileFailure, cause: unknown): string {
  switch (failure.reason) {
    case "invalid-json":
      // Only JSON.parse's message says what is wrong (whether it includes the position depends on
      // the runtime).
      return cause instanceof Error
        ? `The settings file is not valid JSON: ${cause.message}`
        : "The settings file is not valid JSON"
    case "not-settings":
      return 'The settings file has no valid schemaVersion (expected a version like "0.4.0")'
    case "unsupported-version":
      return `Settings file version ${failure.version} is not supported`
    case "newer-version":
      return `Settings file version ${failure.version} is newer than this app`
    case "migration-failed":
      return `Settings file version ${failure.version} could not be migrated`
    case "invalid-fields":
      return `Invalid fields in the settings file: ${failure.issues
        .map((issue) => `${issue.path} (${issue.message})`)
        .join(", ")}`
  }
}

// A failure from validating contents and rejecting. Failures of reading itself (permission errors
// and so on) are not this. Ask SettingsStore's filePath for the settings file location.
export class SettingsFileError extends Error {
  constructor(
    readonly failure: SettingsFileFailure,
    readonly cause?: unknown,
  ) {
    super(failureMessage(failure, cause))
    this.name = "SettingsFileError"
  }
}

// A failure from validating values to save and refusing without writing. Failures of writing itself
// (permission errors, no space and so on) are not this. The same value is refused however many
// times, so the caller cancels just that change.
export class SettingsRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SettingsRejectedError"
  }
}

// The boundary with where settings are saved. The implementation is in adapter/out.
export interface SettingsStore {
  // Reads the settings file, migrates it to the current shape and returns it. Migration is in
  // memory only, not written to the file. If the file does not exist yet, returns defaults. If
  // unreadable, rejects with SettingsFileError.
  load(): Promise<Settings>
  // Writes in the current shape with a version. Refuses with SettingsRejectedError, without
  // writing, values the next launch could not read.
  save(settings: Settings): Promise<void>
  // Sets aside the unreadable settings file, then rewrites it in the current shape. Returns the
  // location of the set-aside file. If it cannot be set aside, fails without writing. If the file
  // vanished before rewriting, writes without setting aside and returns null.
  reset(settings: Settings): Promise<string | null>
  // The settings file location. Used to show the location and open its folder when it could not be
  // read.
  filePath(): Promise<string>
}
