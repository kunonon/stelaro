import { compareVersions } from "@/adapter/out/version"
import { isRecord } from "@/domain/json"

// A step that raises the settings file shape by one.
//
// - `to` is the app release version (version in src-tauri/Cargo.toml) that first shipped that
//   shape.
//   There is no sequence number separate from the release version.
// - `migrate` receives data of the shape just before `to` and returns data of the `to` shape. It
//   does not rewrite the input.
//   It does not update the data's schemaVersion (serializeSettings reassigns it when writing).
// - Write each step as a copy as of that release. Write values as literals and do not refer to
//   domain defaults that may change later.
// - Do not silently pass data that cannot be interpreted. Throw SettingsFileError (invalid-fields).
// - The result of all steps must satisfy the current shape. After migration it goes through the
//   same check as a normal load.
export interface SchemaMigration {
  to: string
  migrate(data: Record<string, unknown>): Record<string, unknown>
}

// Ordered by ascending `to`.
// In a release that changes the settings file shape, add a step here and raise
// CURRENT_SCHEMA_VERSION to the same version.
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  // 0.2.0: added readOnly, the read-only mode field. Until then there was no way to stop changes,
  // so false.
  {
    to: "0.2.0",
    // 0.1.0 has no readOnly, but if true was written by hand, keep it so it takes effect on the
    // safe side.
    migrate: (data) => ({ ...data, readOnly: data.readOnly === true }),
  },
  // 0.3.0: made list columns selectable per kind and added the columns field. Until then there were
  // only default columns, so empty.
  { to: "0.3.0", migrate: (data) => ({ ...data, columns: {} }) },
  // 0.4.0: added system (match the OS color scheme) to theme and made it the default.
  // Earlier dark and light cannot be told apart as user choices, so they are left as is.
  { to: "0.4.0", migrate: (data) => ({ ...data }) },
  // 0.5.0: made read-only per tab and new tabs always open Read-only, so readOnly was discarded.
  // The field is discarded whole, so a file with a non-boolean readOnly can still be read.
  // Added hideConsoleWindows, whether to hide the console windows of exec plugins on Windows. They
  // were not hidden before, so false.
  // Added window (position and size), tabs (the open tabs) and activeTab (the selected tab). They
  // were not remembered before, so empty.
  {
    to: "0.5.0",
    migrate: ({ readOnly: _readOnly, ...rest }) => ({
      ...rest,
      hideConsoleWindows: false,
      window: null,
      tabs: [],
      activeTab: 0,
    }),
  },
  // 0.6.0: added zoom, log view, saved searches, pinned kinds, collapsed headings, recent targets,
  // kubeconfig folder,
  // per-cluster values, Debug images, links to external pages, terminal app, and update check
  // fields.
  // None existed before, so they are set to values that do not change how the screen looks (only
  // the Pod name in logs is shown) or left empty.
  // Added search and view to tabs, and the AWS profile awsProfile to targets.
  // tabs that is not an array, and elements that are not objects, are passed through (the later
  // check rejects them with the location of the written value).
  {
    to: "0.6.0",
    migrate: ({ tabs, ...rest }) => ({
      ...rest,
      tabs: Array.isArray(tabs)
        ? tabs.map((tab) =>
            isRecord(tab)
              ? {
                  ...tab,
                  target: isRecord(tab.target)
                    ? { ...tab.target, awsProfile: null }
                    : tab.target,
                  search: null,
                  view: "list",
                }
              : tab,
          )
        : tabs,
      zoom: 100,
      logView: {
        timestamps: "off",
        wrap: false,
        separators: false,
        podNames: true,
      },
      savedSearches: [],
      pinnedKinds: [],
      collapsedCategories: [],
      recentTargets: [],
      kubeconfigFolder: null,
      clusters: [],
      debugImages: [],
      links: [],
      terminalApp: null,
      checkForUpdates: false,
    }),
  },
]

// The oldest readable schemaVersion. No released version wrote files older than this, so they are
// rejected.
export const SCHEMA_MIN_VERSION = "0.1.0"

// The version of the current shape. When there are steps, it is the same as the last step's `to`
// (checked by a test).
export const CURRENT_SCHEMA_VERSION = "0.6.0"

// The version attached when writing. It is also the upper limit of the versions that can be loaded.
// The running app's version, raised to at least the current shape version. Without raising it,
// current-shape data gets an old version and.
// on the next load the steps are applied again to already migrated data.
export function effectiveSchemaVersion(appVersion: string): string {
  return compareVersions(appVersion, CURRENT_SCHEMA_VERSION) === "older"
    ? CURRENT_SCHEMA_VERSION
    : appVersion
}

// Applies all steps newer than `fromVersion` in order. Data written by any version reaches the
// current shape one step at a time.
// `steps` is an argument for tests to substitute, and is normally not passed.
export function runMigrations(
  data: Record<string, unknown>,
  fromVersion: string,
  steps: readonly SchemaMigration[] = SCHEMA_MIGRATIONS,
): Record<string, unknown> {
  let current = data
  let version = fromVersion
  for (const step of steps) {
    if (compareVersions(version, step.to) === "older") {
      current = step.migrate(current)
      version = step.to
    }
  }
  return current
}
