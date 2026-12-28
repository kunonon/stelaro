import {
  runMigrations,
  SCHEMA_MIGRATIONS,
  SCHEMA_MIN_VERSION,
  type SchemaMigration,
} from "@/adapter/out/migrations"
import { compareVersions, isVersion } from "@/adapter/out/version"
import { isRecord } from "@/domain/json"
import { isRowDensity, ROW_DENSITIES } from "@/domain/resource"
import {
  CLUSTER_COLORS,
  clusterId,
  forwardId,
  type KnownResource,
  knownId,
  type SavedCluster,
  type SavedForward,
  type TemporaryPod,
  temporaryPodId,
} from "@/domain/saved-cluster"
import {
  isTheme,
  LOG_TIMES,
  type SavedLink,
  type SavedLogView,
  type SavedSearch,
  type SavedWindow,
  type Settings,
  savedSearchId,
  THEMES,
  ZOOM_MAX,
  ZOOM_MIN,
} from "@/domain/settings"
import {
  type ConnectionTarget,
  type SavedSource,
  type SavedTab,
  TAB_VIEWS,
  targetId,
} from "@/domain/tabs"
import { SettingsFileError, type SettingsIssue } from "@/port/settings-store"

// Conversion between the body of the settings file (JSON) and Settings. It does not do the file
// reading and writing itself.
//
// File shape:
//   { "schemaVersion": "0.6.0", "theme": "system", "rowDensity": "standard", "hideConsoleWindows":
//   false,
//     "columns": { "/v1/pods": ["Namespace", "Name", "Status"] },
//     "window": { "x": 100, "y": 80, "width": 1280, "height": 800, "maximized": false },
//     "tabs": [{ "target": { "source": { "kind": "default" }, "context": "dev", "fingerprint": "…",
//     "awsProfile": null },
//                "search": null, "view": "list" }],
//     "activeTab": 0, "zoom": 100,
//     "logView": { "timestamps": "off", "wrap": false, "separators": false, "podNames": true },
//     "savedSearches": [{ "name": "Failing", "query": "status=Error" }],
//     "pinnedKinds": ["/pods"], "collapsedCategories": ["storage"],
//     "recentTargets": [(same shape as target in tabs)],
//     "kubeconfigFolder": { "path": "/home/me/kube", "seal": "…" },
//     "clusters": [{ "context": "dev", "server": "https://dev.example.com:6443",
//                    "mark": { "name": "Dev", "color": "teal" }, "namespaces": ["default"],
//                    "forwards": [{ "namespace": "default", "target": { "kind": "/Service", "name":
//                    "web" },
//                                   "port": 80, "localPort": null }],
//                    "known": [{ "kind": "apps/Deployment", "namespace": "default", "name": "web"
//                    }],
//                    "temporaryPods": [{ "namespace": "default", "name": "debug-1", "uid": "…" }]
//                    }],
//     "debugImages": ["busybox"],
//     "links": [{ "label": "Logs", "kinds": ["/Pod"], "contexts": ["dev"], "url":
//     "https://logs.example.com/{name}" }],
//     "terminalApp": null, "checkForUpdates": false }
// There are 3 ways of writing a kind, and they are not mixed.
//   columns keys: "group/version/plural" ("/v1/pods")
//   pinnedKinds: "group/plural" ("/pods")
//   kinds of links, kind of known and forwards: "group/kind" ("/Pod")
// Unknown fields are ignored on read and dropped on save.

// Builds an error sentence of the form expected "a", "b" or "c" from the list of values.
function expectedOneOf(values: readonly string[]): string {
  return `expected ${values
    .slice(0, -1)
    .map((value) => `"${value}"`)
    .join(", ")} or "${values[values.length - 1]}"`
}

// Collects errors in the per-kind list of column names with their locations. Empty if none.
function columnsIssues(value: unknown): SettingsIssue[] {
  if (!isRecord(value)) {
    return [
      { path: "columns", message: "expected an object of column name lists" },
    ]
  }
  const issues: SettingsIssue[] = []
  for (const [kind, names] of Object.entries(value)) {
    const path = `columns[${JSON.stringify(kind)}]`
    if (!Array.isArray(names)) {
      issues.push({ path, message: "expected a list of column names" })
      continue
    }
    // Two identical column names would duplicate the columns drawn on screen.
    const seen = new Set<string>()
    names.forEach((name, at) => {
      if (typeof name !== "string") {
        issues.push({
          path: `${path}[${at}]`,
          message: "expected a column name",
        })
      } else if (seen.has(name)) {
        issues.push({
          path: `${path}[${at}]`,
          message: "duplicate column name",
        })
      }
      seen.add(name)
    })
  }
  return issues
}

function isColumns(value: unknown): value is Record<string, string[]> {
  return columnsIssues(value).length === 0
}

const isInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value)

// A function that reads one value. If it does not accept it, it adds to issues with the location.
// The return value when added may not match the shape, but parseSettingsFile rejects everything
// together at the end, so it is not used.
type Parse<T> = (value: unknown, path: string, issues: SettingsIssue[]) => T

// Reads a value satisfying the condition as is.
function check<T>(accepts: (value: unknown) => boolean, message: string) {
  const parse: Parse<T> = (value, path, issues) => {
    if (!accepts(value)) issues.push({ path, message })
    return value as T
  }
  return parse
}

const isFilled = (value: unknown) => typeof value === "string" && value !== ""

// A non-empty string.
const filled = (message: string) => check<string>(isFilled, message)
const filledOrNull = (message: string) =>
  check<string | null>((value) => value === null || isFilled(value), message)
const flag = check<boolean>(
  (value) => typeof value === "boolean",
  "expected true or false",
)
const textOrNull = check<string | null>(
  (value) => value === null || typeof value === "string",
  "expected null or a string",
)
const oneOf = <T extends string>(values: readonly T[]) =>
  check<T>(
    (value) => values.some((known) => known === value),
    expectedOneOf(values),
  )
const isWithin = (value: unknown, min: number, max: number) =>
  isInteger(value) && value >= min && value <= max

// Rebuilds from known fields only. Fields are all listed as in the type (omissions are found by
// type checking).
function object<T>(
  fields: { [K in keyof T]: Parse<T[K]> },
  message = "expected an object",
): Parse<T> {
  return (value, path, issues) => {
    if (!isRecord(value)) {
      issues.push({ path, message })
      return value as T
    }
    return Object.fromEntries(
      Object.entries<Parse<unknown>>(fields).map(([name, parse]) => [
        name,
        parse(value[name], path ? `${path}.${name}` : name, issues),
      ]),
    ) as T
  }
}

const nullOr =
  <T>(parse: Parse<T>): Parse<T | null> =>
  (value, path, issues) =>
    value === null ? null : parse(value, path, issues)

// Reads an array. Passing unique also rejects two identical entries.
// Exceeding the count limit does not reject (tidySettings drops the excess on the next save).
function listOf<T>(
  parse: Parse<T>,
  message: string,
  unique?: { idOf: (item: T) => string; message: string },
): Parse<T[]> {
  return (value, path, issues) => {
    if (!Array.isArray(value)) {
      issues.push({ path, message })
      return []
    }
    const seen = new Set<string>()
    return value.map((entry, at) => {
      const before = issues.length
      const item = parse(entry, `${path}[${at}]`, issues)
      // Sameness cannot be decided from malformed elements.
      if (unique && issues.length === before) {
        const id = unique.idOf(item)
        if (seen.has(id)) {
          issues.push({ path: `${path}[${at}]`, message: unique.message })
        }
        seen.add(id)
      }
      return item
    })
  }
}

// Rebuilds the window position and size from known fields only. Adds errors to issues with their
// location and returns null.
function parseWindow(
  value: unknown,
  issues: SettingsIssue[],
): SavedWindow | null {
  if (value === null) return null
  if (!isRecord(value)) {
    issues.push({ path: "window", message: "expected null or an object" })
    return null
  }
  const { x, y, width, height, maximized } = value
  const before = issues.length
  for (const [name, field] of Object.entries({ x, y })) {
    if (!isInteger(field)) {
      issues.push({ path: `window.${name}`, message: "expected an integer" })
    }
  }
  for (const [name, field] of Object.entries({ width, height })) {
    if (!isInteger(field) || field < 1) {
      issues.push({
        path: `window.${name}`,
        message: "expected an integer of 1 or more",
      })
    }
  }
  if (typeof maximized !== "boolean") {
    issues.push({ path: "window.maximized", message: "expected true or false" })
  }
  if (issues.length !== before) return null
  return {
    x: x as number,
    y: y as number,
    width: width as number,
    height: height as number,
    maximized: maximized as boolean,
  }
}

const SOURCE_KINDS = ["default", "file", "text", "wsl"] as const

// A source without a seal (written by a version before seals, or by hand) is read as null, as when
// the seal does not match.
// The seal cannot be verified, so the code that uses the source does not read it automatically and
// has the user reselect it. The whole file is not rejected.
const seal: Parse<string | null> = (value, path, issues) =>
  textOrNull(value === undefined ? null : value, path, issues)

// Rebuilds the source. Rejects kinds not in kinds. Pasted sources take a shape without the body
// (even if a body was written, it is dropped).
function parseSource(
  value: unknown,
  path: string,
  issues: SettingsIssue[],
  kinds: readonly SavedSource["kind"][] = SOURCE_KINDS,
): SavedSource | null {
  if (!isRecord(value)) {
    issues.push({ path, message: "expected an object" })
    return null
  }
  switch (kinds.find((kind) => kind === value.kind)) {
    case "default":
      return { kind: "default" }
    case "text":
      return { kind: "text" }
    case "file":
      return {
        kind: "file",
        path: filled("expected a file path")(
          value.path,
          `${path}.path`,
          issues,
        ),
        seal: seal(value.seal, `${path}.seal`, issues),
      }
    case "wsl":
      return {
        kind: "wsl",
        distribution: filled("expected the name of a WSL distribution")(
          value.distribution,
          `${path}.distribution`,
          issues,
        ),
        path: filledOrNull("expected null or a file path")(
          value.path,
          `${path}.path`,
          issues,
        ),
        seal: seal(value.seal, `${path}.seal`, issues),
      }
    default:
      issues.push({ path: `${path}.kind`, message: expectedOneOf(kinds) })
      return null
  }
}

// Rebuilds a target from known fields only. readOnly and the like are dropped even if written.
const targetWith = (kinds: readonly SavedSource["kind"][], message: string) =>
  object<ConnectionTarget>(
    {
      source: (value, path, issues) =>
        parseSource(value, path, issues, kinds) as SavedSource,
      context: filled("expected a context name"),
      fingerprint: textOrNull,
      awsProfile: filledOrNull("expected null or the name of an AWS profile"),
    },
    message,
  )

const parseTabs = listOf(
  object<SavedTab>({
    target: nullOr(
      targetWith(SOURCE_KINDS, "expected null or a connection target"),
    ),
    search: textOrNull,
    view: oneOf(TAB_VIEWS),
  }),
  "expected a list of tabs",
)

// "group/plural". Kubernetes restricts plurals to lowercase, so uppercase is rejected as a mix-up
// with kind.
const kindPlural = check<string>(
  (value) => typeof value === "string" && /^[^/]*\/[^/A-Z]+$/.test(value),
  'expected a group and a plural name, like "apps/deployments" or "/pods"',
)
// "group/kind"
const kindName = check<string>(
  (value) => typeof value === "string" && /^[^/]*\/[^/]+$/.test(value),
  'expected a group and a kind, like "apps/Deployment" or "/Pod"',
)
const port = "expected a port from 1 to 65535"
const isPort = (value: unknown) => isWithin(value, 1, 65535)
const namespaceName = filled("expected a namespace")
const resourceName = filled("expected a resource name")

const parseClusters = listOf(
  object<SavedCluster>({
    context: filled("expected a context name"),
    server: filled("expected the URL of an API server"),
    mark: nullOr(
      object<NonNullable<SavedCluster["mark"]>>(
        { name: filled("expected a name"), color: oneOf(CLUSTER_COLORS) },
        "expected null or an object",
      ),
    ),
    namespaces: listOf(namespaceName, "expected a list of namespaces", {
      idOf: String,
      message: "duplicate namespace",
    }),
    forwards: listOf(
      object<SavedForward>({
        namespace: namespaceName,
        target: object<SavedForward["target"]>({
          kind: kindName,
          name: resourceName,
        }),
        port: check(isPort, port),
        localPort: check(
          (value) => value === null || isPort(value),
          `${port}, or null`,
        ),
      }),
      "expected a list of port forwards",
      { idOf: forwardId, message: "duplicate port forward" },
    ),
    known: listOf(
      object<KnownResource>({
        kind: kindName,
        namespace: check(
          (value) => typeof value === "string",
          "expected a namespace, or an empty string for a cluster-scoped kind",
        ),
        name: resourceName,
      }),
      "expected a list of resources",
      { idOf: knownId, message: "duplicate resource" },
    ),
    temporaryPods: listOf(
      object<TemporaryPod>({
        namespace: namespaceName,
        name: resourceName,
        uid: filled("expected a uid"),
      }),
      "expected a list of pods",
      { idOf: temporaryPodId, message: "duplicate pod" },
    ),
  }),
  "expected a list of clusters",
  { idOf: clusterId, message: "duplicate cluster" },
)

// Fields added in 0.6.0.
type AddedIn060 = Omit<
  Settings,
  | "theme"
  | "rowDensity"
  | "hideConsoleWindows"
  | "columns"
  | "window"
  | "tabs"
  | "activeTab"
>
const parseAdded = object<AddedIn060>({
  zoom: check(
    (value) => isWithin(value, ZOOM_MIN, ZOOM_MAX),
    `expected an integer from ${ZOOM_MIN} to ${ZOOM_MAX}`,
  ),
  logView: object<SavedLogView>({
    timestamps: oneOf(LOG_TIMES),
    wrap: flag,
    separators: flag,
    podNames: flag,
  }),
  savedSearches: listOf(
    object<SavedSearch>({
      name: filled("expected a name"),
      query: filled("expected a search query"),
    }),
    "expected a list of saved searches",
    { idOf: savedSearchId, message: "duplicate name" },
  ),
  pinnedKinds: listOf(kindPlural, "expected a list of kinds", {
    idOf: String,
    message: "duplicate kind",
  }),
  collapsedCategories: listOf(
    filled("expected a category"),
    "expected a list of categories",
    { idOf: String, message: "duplicate category" },
  ),
  // Pasted sources do not save the body and cannot reconnect. They are not accepted as recent
  // targets.
  recentTargets: listOf(
    targetWith(["default", "file", "wsl"], "expected a connection target"),
    "expected a list of connection targets",
    { idOf: targetId, message: "duplicate connection target" },
  ),
  kubeconfigFolder: nullOr(
    object<NonNullable<Settings["kubeconfigFolder"]>>(
      { path: filled("expected a folder path"), seal },
      "expected null or an object",
    ),
  ),
  clusters: parseClusters,
  debugImages: listOf(
    filled("expected an image name"),
    "expected a list of image names",
    { idOf: String, message: "duplicate image name" },
  ),
  // Identical labels are not rejected, because they can be used to split URLs per context.
  // The template contents (that no value is filled into the host name) are checked by the code that
  // uses them, at registration and when opening.
  links: listOf(
    object<SavedLink>({
      label: filled("expected a label"),
      kinds: listOf(kindName, "expected a list of kinds"),
      contexts: listOf(
        filled("expected a context name"),
        "expected a list of context names",
      ),
      url: check(
        (value) => typeof value === "string" && /^https?:\/\/./i.test(value),
        "expected a URL that starts with http:// or https://",
      ),
    }),
    "expected a list of links",
  ),
  terminalApp: filledOrNull("expected null or the ID of a terminal app"),
  checkForUpdates: flag,
})

// Reads the body into Settings of the current shape.
// `currentVersion` is the upper limit of the readable versions (effectiveSchemaVersion).
// What cannot be read is not filled with defaults but rejected with a reason via SettingsFileError.
// `steps` is an argument for tests to substitute, and is normally not passed.
export function parseSettingsFile(
  text: string,
  currentVersion: string,
  steps: readonly SchemaMigration[] = SCHEMA_MIGRATIONS,
): Settings {
  let raw: unknown
  try {
    // Some editors save UTF-8 with a BOM, and JSON.parse does not accept a leading U+FEFF.
    raw = JSON.parse(text.replace(/^\uFEFF/, ""))
  } catch (cause) {
    throw new SettingsFileError({ reason: "invalid-json" }, cause)
  }
  if (
    !isRecord(raw) ||
    typeof raw.schemaVersion !== "string" ||
    !isVersion(raw.schemaVersion)
  ) {
    throw new SettingsFileError({ reason: "not-settings" })
  }
  const version = raw.schemaVersion
  if (compareVersions(version, SCHEMA_MIN_VERSION) === "older") {
    throw new SettingsFileError({ reason: "unsupported-version", version })
  }
  if (compareVersions(version, currentVersion) === "newer") {
    throw new SettingsFileError({ reason: "newer-version", version })
  }

  let data: Record<string, unknown>
  try {
    data = runMigrations(raw, version, steps)
  } catch (cause) {
    if (cause instanceof SettingsFileError) throw cause
    throw new SettingsFileError({ reason: "migration-failed", version }, cause)
  }

  const { theme, rowDensity, hideConsoleWindows, columns, activeTab } = data
  const issues: SettingsIssue[] = []
  if (!isTheme(theme)) {
    issues.push({
      path: "theme",
      message: expectedOneOf(THEMES),
    })
  }
  if (!isRowDensity(rowDensity)) {
    issues.push({
      path: "rowDensity",
      message: expectedOneOf(ROW_DENSITIES),
    })
  }
  if (typeof hideConsoleWindows !== "boolean") {
    issues.push({
      path: "hideConsoleWindows",
      message: "expected true or false",
    })
  }
  issues.push(...columnsIssues(columns))
  // window and tabs are machine-written fields, but like other fields, an error rejects the whole
  // file.
  const savedWindow = parseWindow(data.window, issues)
  const tabs = parseTabs(data.tabs, "tabs", issues)
  if (
    !isInteger(activeTab) ||
    activeTab < 0 ||
    activeTab >= Math.max(tabs.length, 1)
  ) {
    issues.push({
      path: "activeTab",
      message: "expected the position of one of the tabs",
    })
  }
  const added = parseAdded(data, "", issues)
  if (
    !isTheme(theme) ||
    !isRowDensity(rowDensity) ||
    typeof hideConsoleWindows !== "boolean" ||
    !isColumns(columns) ||
    issues.length > 0
  ) {
    throw new SettingsFileError({ reason: "invalid-fields", issues })
  }
  return {
    theme,
    rowDensity,
    hideConsoleWindows,
    columns,
    window: savedWindow,
    tabs,
    activeTab: activeTab as number,
    ...added,
  }
}

// Makes the body in the current shape with the version attached. Written indented so that people
// can read and edit it.
export function serializeSettings(
  settings: Settings,
  schemaVersion: string,
): string {
  // Typed so that type checking finds forgotten fields.
  const file: Settings & { schemaVersion: string } = {
    schemaVersion,
    theme: settings.theme,
    rowDensity: settings.rowDensity,
    hideConsoleWindows: settings.hideConsoleWindows,
    columns: settings.columns,
    window: settings.window,
    tabs: settings.tabs,
    activeTab: settings.activeTab,
    zoom: settings.zoom,
    logView: settings.logView,
    savedSearches: settings.savedSearches,
    pinnedKinds: settings.pinnedKinds,
    collapsedCategories: settings.collapsedCategories,
    recentTargets: settings.recentTargets,
    kubeconfigFolder: settings.kubeconfigFolder,
    clusters: settings.clusters,
    debugImages: settings.debugImages,
    links: settings.links,
    terminalApp: settings.terminalApp,
    checkForUpdates: settings.checkForUpdates,
  }
  return `${JSON.stringify(file, null, 2)}\n`
}
