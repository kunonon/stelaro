import { expect, it } from "vitest"
import {
  CURRENT_SCHEMA_VERSION,
  type SchemaMigration,
} from "@/adapter/out/migrations"
import {
  parseSettingsFile,
  serializeSettings,
} from "@/adapter/out/settings-file"
import {
  DEFAULT_SETTINGS,
  type Settings,
  tidySettings,
} from "@/domain/settings"
import {
  SettingsFileError,
  type SettingsFileFailure,
} from "@/port/settings-store"

// Extracts the reason when loading is rejected. Fails the test if it is not rejected.
function failureOf(read: () => unknown): SettingsFileFailure {
  try {
    read()
  } catch (error) {
    if (error instanceof SettingsFileError) return error.failure
    throw error
  }
  throw new Error("A body that should have been rejected was read")
}

// A version newer than this app. Stays newer however high the current version gets.
const NEWER_VERSION = "99.0.0"

const file = (fields: Record<string, unknown>) => JSON.stringify(fields)

// A body of the current shape. Fields are built from the defaults to reduce what needs fixing when
// the shape changes.
// (past version shapes are held as literals in released-shapes.test.ts).
const CURRENT = { ...DEFAULT_SETTINGS, schemaVersion: CURRENT_SCHEMA_VERSION }

// The location and reason of fields rejected by the check.
const issuesOf = (fields: Record<string, unknown>) => {
  const failure = failureOf(() =>
    parseSettingsFile(file({ ...CURRENT, ...fields }), CURRENT_SCHEMA_VERSION),
  )
  if (failure.reason !== "invalid-fields") throw new Error(failure.reason)
  return failure.issues.map(({ path, message }) => [path, message])
}

// Settings with values different from the defaults in every field.
const FULL: Settings = {
  theme: "light",
  rowDensity: "compact",
  hideConsoleWindows: true,
  columns: { "/v1/pods": ["Namespace", "Name", "CPU"] },
  window: { x: -20, y: 40, width: 1280, height: 800, maximized: true },
  tabs: [
    {
      target: {
        source: { kind: "file", path: "/home/me/.kube/prod", seal: "cd34" },
        context: "prod",
        fingerprint: "ab12",
        awsProfile: "admin",
      },
      search: "status=Error",
      view: "map",
    },
    {
      target: {
        source: {
          kind: "wsl",
          distribution: "Ubuntu",
          path: "/home/me/.kube/config",
          seal: "ef56",
        },
        context: "wsl",
        fingerprint: null,
        awsProfile: null,
      },
      search: "",
      view: "list",
    },
    { target: null, search: null, view: "list" },
  ],
  activeTab: 1,
  zoom: 125,
  logView: { timestamps: "utc", wrap: true, separators: true, podNames: false },
  savedSearches: [{ name: "Failing", query: "status=Error" }],
  pinnedKinds: ["/pods", "apps/deployments", "argoproj.io/applications"],
  collapsedCategories: ["storage"],
  recentTargets: [
    {
      source: { kind: "default" },
      context: "dev",
      fingerprint: "ab12",
      awsProfile: null,
    },
    {
      source: { kind: "wsl", distribution: "Ubuntu", path: null, seal: null },
      context: "dev",
      fingerprint: null,
      awsProfile: null,
    },
  ],
  kubeconfigFolder: { path: "/home/me/kube", seal: "aa11" },
  clusters: [
    {
      context: "dev",
      server: "https://dev.example.com:6443",
      mark: { name: "Dev", color: "teal" },
      namespaces: ["default", "web"],
      forwards: [
        {
          namespace: "web",
          target: { kind: "/Service", name: "web" },
          port: 80,
          localPort: 8080,
        },
        {
          namespace: "web",
          target: { kind: "apps/Deployment", name: "web" },
          port: 65535,
          localPort: null,
        },
      ],
      known: [
        { kind: "apps/Deployment", namespace: "web", name: "web" },
        // Cluster-wide kinds have an empty namespace.
        { kind: "/Node", namespace: "", name: "node-1" },
      ],
      temporaryPods: [{ namespace: "web", name: "debug-1", uid: "u1" }],
    },
    // The same context name with a different API server is a different target.
    {
      context: "dev",
      server: "https://other.example.com",
      mark: null,
      namespaces: ["a"],
      forwards: [],
      known: [],
      temporaryPods: [],
    },
  ],
  debugImages: ["busybox", "nicolaka/netshoot"],
  links: [
    {
      label: "Logs",
      kinds: ["/Pod"],
      contexts: ["dev"],
      url: "https://logs.example.com/{name}",
    },
    // The same label can be registered separately per context.
    { label: "Logs", kinds: [], contexts: [], url: "HTTP://logs.test/{name}" },
  ],
  terminalApp: "iterm2",
  checkForUpdates: true,
}

it("a body written with non-default values in every field is read as the same settings", () => {
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    expect(FULL[key]).not.toEqual(DEFAULT_SETTINGS[key])
  }
  const text = serializeSettings(FULL, CURRENT_SCHEMA_VERSION)

  expect(JSON.parse(text)).toEqual({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    ...FULL,
  })
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual(FULL)
})

it("reads a body with a leading BOM", () => {
  const text = `\uFEFF${serializeSettings(FULL, CURRENT_SCHEMA_VERSION)}`

  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual(FULL)
})

it("reads and writes the defaults (theme is system, which follows the OS)", () => {
  expect(DEFAULT_SETTINGS.theme).toBe("system")
  expect(
    parseSettingsFile(
      serializeSettings(DEFAULT_SETTINGS, CURRENT_SCHEMA_VERSION),
      CURRENT_SCHEMA_VERSION,
    ),
  ).toEqual(DEFAULT_SETTINGS)
})

it("ignores unknown fields", () => {
  expect(
    parseSettingsFile(
      file({ ...CURRENT, future: true }),
      CURRENT_SCHEMA_VERSION,
    ),
  ).toEqual(DEFAULT_SETTINGS)
})

it("rejects a body that cannot be read as JSON", () => {
  expect(
    failureOf(() => parseSettingsFile("{ theme: dark", CURRENT_SCHEMA_VERSION)),
  ).toEqual({
    reason: "invalid-json",
  })
})

it("rejects anything that is not an object with a numeric-version schemaVersion", () => {
  const { schemaVersion: _, ...fields } = CURRENT
  for (const text of [
    "[]",
    "null",
    file(fields),
    file({ ...fields, schemaVersion: 1 }),
    file({ ...fields, schemaVersion: "latest" }),
    file({ ...fields, schemaVersion: "v0.4.0" }),
    file({ ...fields, schemaVersion: "0.4.0-beta.1" }),
  ]) {
    expect(
      failureOf(() => parseSettingsFile(text, CURRENT_SCHEMA_VERSION)),
    ).toEqual({
      reason: "not-settings",
    })
  }
})

it("rejects a body written by a version newer than this app", () => {
  const text = file({ ...CURRENT, schemaVersion: NEWER_VERSION })

  expect(
    failureOf(() => parseSettingsFile(text, CURRENT_SCHEMA_VERSION)),
  ).toEqual({
    reason: "newer-version",
    version: NEWER_VERSION,
  })
})

it("rejects a body older than the oldest readable version", () => {
  const text = file({ ...CURRENT, schemaVersion: "0.0.9" })

  expect(
    failureOf(() => parseSettingsFile(text, CURRENT_SCHEMA_VERSION)),
  ).toEqual({
    reason: "unsupported-version",
    version: "0.0.9",
  })
})

it("rejects a missing or unacceptable field with its location instead of filling defaults", () => {
  const text = file({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    theme: "blue",
    hideConsoleWindows: "yes",
  })

  expect(
    failureOf(() => parseSettingsFile(text, CURRENT_SCHEMA_VERSION)),
  ).toEqual({
    reason: "invalid-fields",
    issues: [
      { path: "theme", message: 'expected "system", "light" or "dark"' },
      {
        path: "rowDensity",
        message: 'expected "comfortable", "standard" or "compact"',
      },
      { path: "hideConsoleWindows", message: "expected true or false" },
      { path: "columns", message: "expected an object of column name lists" },
      { path: "window", message: "expected null or an object" },
      { path: "tabs", message: "expected a list of tabs" },
      {
        path: "activeTab",
        message: "expected the position of one of the tabs",
      },
      { path: "zoom", message: "expected an integer from 25 to 500" },
      { path: "logView", message: "expected an object" },
      { path: "savedSearches", message: "expected a list of saved searches" },
      { path: "pinnedKinds", message: "expected a list of kinds" },
      { path: "collapsedCategories", message: "expected a list of categories" },
      {
        path: "recentTargets",
        message: "expected a list of connection targets",
      },
      { path: "kubeconfigFolder", message: "expected null or an object" },
      { path: "clusters", message: "expected a list of clusters" },
      { path: "debugImages", message: "expected a list of image names" },
      { path: "links", message: "expected a list of links" },
      {
        path: "terminalApp",
        message: "expected null or the ID of a terminal app",
      },
      { path: "checkForUpdates", message: "expected true or false" },
    ],
  })
})

it("rejects with a location when columns is not a list of column names per kind", () => {
  const cases: [unknown, { path: string; message: string }[]][] = [
    [
      [],
      [{ path: "columns", message: "expected an object of column name lists" }],
    ],
    [
      { "/v1/pods": "Name" },
      [
        {
          path: 'columns["/v1/pods"]',
          message: "expected a list of column names",
        },
      ],
    ],
    [
      { "/v1/pods": ["Name", 1], "apps/v1/deployments": ["Name", "Name"] },
      [
        { path: 'columns["/v1/pods"][1]', message: "expected a column name" },
        {
          path: 'columns["apps/v1/deployments"][1]',
          message: "duplicate column name",
        },
      ],
    ],
  ]
  for (const [columns, issues] of cases) {
    const text = file({ ...CURRENT, columns })

    expect(
      failureOf(() => parseSettingsFile(text, CURRENT_SCHEMA_VERSION)),
    ).toEqual({ reason: "invalid-fields", issues })
  }
})

it("discards readOnly from up to 0.4.0, including hand-written true and non-boolean values", () => {
  // 0.1.0 has no readOnly, but there are users who wrote true by hand (the 0.2.0 step preserved
  // it).
  const handWritten = file({
    schemaVersion: "0.1.0",
    theme: "light",
    rowDensity: "compact",
    readOnly: true,
  })
  expect(parseSettingsFile(handWritten, CURRENT_SCHEMA_VERSION)).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "light",
    rowDensity: "compact",
  })
  // A value rejected with invalid-fields up to 0.4.0.
  const invalid = file({
    schemaVersion: "0.4.0",
    theme: "dark",
    rowDensity: "standard",
    readOnly: "yes",
    columns: {},
  })
  expect(parseSettingsFile(invalid, CURRENT_SCHEMA_VERSION)).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "dark",
  })
})

it("brings an old body to the current shape through the steps before checking it", () => {
  // A step assuming that all other fields of theme were added in 0.4.0.
  const steps: SchemaMigration[] = [
    {
      to: "0.4.0",
      migrate: (data) => ({
        ...DEFAULT_SETTINGS,
        hideConsoleWindows: true,
        ...data,
      }),
    },
  ]
  const old = file({ schemaVersion: "0.1.0", theme: "light" })

  expect(parseSettingsFile(old, CURRENT_SCHEMA_VERSION, steps)).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "light",
    hideConsoleWindows: true,
  })
})

it("rejects with the writing version when a step fails", () => {
  const steps: SchemaMigration[] = [
    {
      to: "0.4.0",
      migrate: () => {
        throw new TypeError("boom")
      },
    },
  ]
  const old = file({ schemaVersion: "0.1.0", theme: "light" })

  expect(
    failureOf(() => parseSettingsFile(old, CURRENT_SCHEMA_VERSION, steps)),
  ).toEqual({
    reason: "migration-failed",
    version: "0.1.0",
  })
})

it("rejects with a step's SettingsFileError reason as is, without rewrapping", () => {
  const failure: SettingsFileFailure = {
    reason: "invalid-fields",
    issues: [{ path: "theme", message: "x" }],
  }
  const steps: SchemaMigration[] = [
    {
      to: "0.4.0",
      migrate: () => {
        throw new SettingsFileError(failure)
      },
    },
  ]
  const old = file({ schemaVersion: "0.1.0", theme: "light" })

  expect(
    failureOf(() => parseSettingsFile(old, CURRENT_SCHEMA_VERSION, steps)),
  ).toEqual(failure)
})

it("rejects with invalid-fields when the result of the steps does not satisfy the current shape", () => {
  const steps: SchemaMigration[] = [
    {
      to: "0.4.0",
      migrate: ({ theme: _, ...rest }) => ({
        ...rest,
        hideConsoleWindows: false,
      }),
    },
  ]
  const old = file({ schemaVersion: "0.1.0", theme: "light" })

  expect(
    failureOf(() => parseSettingsFile(old, CURRENT_SCHEMA_VERSION, steps)),
  ).toMatchObject({
    reason: "invalid-fields",
    issues: expect.arrayContaining([
      expect.objectContaining({ path: "theme" }),
    ]),
  })
})

it("the message for a schemaVersion unreadable as a version shows how to write a version", () => {
  expect(new SettingsFileError({ reason: "not-settings" }).message).toContain(
    'a version like "0.4.0"',
  )
})

it("the message for unreadable JSON includes the JSON.parse reason", () => {
  let message = ""
  try {
    parseSettingsFile("{", CURRENT_SCHEMA_VERSION)
  } catch (error) {
    message = (error as Error).message
  }

  expect(message).toMatch(/^The settings file is not valid JSON: .+/)
})

it("rejects errors in window and tabs with their location", () => {
  const cases: [
    Record<string, unknown>,
    { path: string; message: string }[],
  ][] = [
    [
      { window: { x: 1.5, y: 0, width: 0, height: 600, maximized: "no" } },
      [
        { path: "window.x", message: "expected an integer" },
        { path: "window.width", message: "expected an integer of 1 or more" },
        { path: "window.maximized", message: "expected true or false" },
      ],
    ],
    [
      {
        tabs: [
          {
            target: {
              source: { kind: "url" },
              context: "",
              fingerprint: 1,
              awsProfile: "",
            },
            search: 1,
            view: "grid",
          },
          {
            target: {
              source: { kind: "file", path: "", seal: 1 },
              context: "a",
              awsProfile: null,
            },
            search: null,
            view: "list",
          },
          "tab",
        ],
        activeTab: 0,
      },
      [
        {
          path: "tabs[0].target.source.kind",
          message: 'expected "default", "file", "text" or "wsl"',
        },
        { path: "tabs[0].target.context", message: "expected a context name" },
        {
          path: "tabs[0].target.fingerprint",
          message: "expected null or a string",
        },
        {
          path: "tabs[0].target.awsProfile",
          message: "expected null or the name of an AWS profile",
        },
        { path: "tabs[0].search", message: "expected null or a string" },
        { path: "tabs[0].view", message: 'expected "list" or "map"' },
        { path: "tabs[1].target.source.path", message: "expected a file path" },
        {
          path: "tabs[1].target.source.seal",
          message: "expected null or a string",
        },
        {
          path: "tabs[1].target.fingerprint",
          message: "expected null or a string",
        },
        { path: "tabs[2]", message: "expected an object" },
      ],
    ],
    [
      {
        tabs: [{ target: null, search: null, view: "list" }],
        activeTab: 1,
      },
      [
        {
          path: "activeTab",
          message: "expected the position of one of the tabs",
        },
      ],
    ],
    [
      { activeTab: -1 },
      [
        {
          path: "activeTab",
          message: "expected the position of one of the tabs",
        },
      ],
    ],
  ]
  for (const [fields, issues] of cases) {
    expect(
      failureOf(() =>
        parseSettingsFile(
          file({ ...CURRENT, ...fields }),
          CURRENT_SCHEMA_VERSION,
        ),
      ),
    ).toEqual({ reason: "invalid-fields", issues })
  }
})

it("drops readOnly written on a pasted body or tab at load and does not write it out", () => {
  const text = file({
    ...CURRENT,
    tabs: [
      {
        readOnly: false,
        target: {
          source: { kind: "text", text: "apiVersion: v1\nusers: [secret]" },
          context: "pasted",
          fingerprint: null,
          awsProfile: null,
          readOnly: false,
        },
        search: null,
        view: "list",
      },
    ],
  })

  const settings = parseSettingsFile(text, CURRENT_SCHEMA_VERSION)
  expect(settings.tabs).toEqual([
    {
      target: {
        source: { kind: "text" },
        context: "pasted",
        fingerprint: null,
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
  ])
  const written = serializeSettings(settings, CURRENT_SCHEMA_VERSION)
  expect(written).not.toContain("secret")
  expect(written).not.toContain("readOnly")
})

it("rebuilds a file source from kind, path and seal only, and writes no other fields", () => {
  const text = file({
    ...CURRENT,
    tabs: [
      {
        target: {
          source: {
            kind: "file",
            path: "/home/me/.kube/prod",
            seal: "cd34",
            text: "users: [secret]",
            token: "secret",
          },
          context: "prod",
          fingerprint: "ab12",
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
    ],
  })

  const settings = parseSettingsFile(text, CURRENT_SCHEMA_VERSION)
  expect(settings.tabs).toEqual([
    {
      target: {
        source: { kind: "file", path: "/home/me/.kube/prod", seal: "cd34" },
        context: "prod",
        fingerprint: "ab12",
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
  ])
  expect(serializeSettings(settings, CURRENT_SCHEMA_VERSION)).not.toContain(
    "secret",
  )
})

it("reads a file tab without a seal with a null seal, as for a mismatch, and the whole file is readable", () => {
  const text = file({
    ...CURRENT,
    tabs: [
      {
        target: {
          source: { kind: "file", path: "/home/me/.kube/prod" },
          context: "prod",
          fingerprint: "ab12",
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
      {
        target: {
          source: { kind: "default" },
          context: "dev",
          fingerprint: "cd34",
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
    ],
    activeTab: 1,
  })

  const settings = parseSettingsFile(text, CURRENT_SCHEMA_VERSION)
  expect(settings.tabs).toEqual([
    {
      target: {
        source: { kind: "file", path: "/home/me/.kube/prod", seal: null },
        context: "prod",
        fingerprint: "ab12",
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
    {
      target: {
        source: { kind: "default" },
        context: "dev",
        fingerprint: "cd34",
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
  ])
  expect(settings.activeTab).toBe(1)
})

it("rejects errors in fields added in 0.6.0 with a location per field", () => {
  const cases: [Record<string, unknown>, [string, string][]][] = [
    [{ zoom: 24 }, [["zoom", "expected an integer from 25 to 500"]]],
    [{ zoom: 501 }, [["zoom", "expected an integer from 25 to 500"]]],
    [{ zoom: 100.5 }, [["zoom", "expected an integer from 25 to 500"]]],
    [
      { logView: { timestamps: true, wrap: "no", separators: false } },
      [
        ["logView.timestamps", 'expected "off", "local" or "utc"'],
        ["logView.wrap", "expected true or false"],
        ["logView.podNames", "expected true or false"],
      ],
    ],
    [
      {
        savedSearches: [
          { name: "a", query: "x" },
          { name: "", query: "" },
          { name: "a", query: "y" },
        ],
      },
      [
        ["savedSearches[1].name", "expected a name"],
        ["savedSearches[1].query", "expected a search query"],
        ["savedSearches[2]", "duplicate name"],
      ],
    ],
    [
      { pinnedKinds: ["pods", "/v1/pods", "/", "/Pod", "/pods", "/pods"] },
      [
        ...[0, 1, 2, 3].map((at): [string, string] => [
          `pinnedKinds[${at}]`,
          'expected a group and a plural name, like "apps/deployments" or "/pods"',
        ]),
        ["pinnedKinds[5]", "duplicate kind"],
      ],
    ],
    [
      { collapsedCategories: ["", "a", "a"] },
      [
        ["collapsedCategories[0]", "expected a category"],
        ["collapsedCategories[2]", "duplicate category"],
      ],
    ],
    [
      { kubeconfigFolder: { path: "", seal: 1 } },
      [
        ["kubeconfigFolder.path", "expected a folder path"],
        ["kubeconfigFolder.seal", "expected null or a string"],
      ],
    ],
    [
      { debugImages: ["", "a", "a"] },
      [
        ["debugImages[0]", "expected an image name"],
        ["debugImages[2]", "duplicate image name"],
      ],
    ],
    [
      {
        links: [
          { label: "", kinds: ["Pod"], contexts: [""], url: "javascript:x" },
          { label: "a", kinds: "all", contexts: null, url: "https://" },
        ],
      },
      [
        ["links[0].label", "expected a label"],
        [
          "links[0].kinds[0]",
          'expected a group and a kind, like "apps/Deployment" or "/Pod"',
        ],
        ["links[0].contexts[0]", "expected a context name"],
        ["links[0].url", "expected a URL that starts with http:// or https://"],
        ["links[1].kinds", "expected a list of kinds"],
        ["links[1].contexts", "expected a list of context names"],
        ["links[1].url", "expected a URL that starts with http:// or https://"],
      ],
    ],
    [
      { terminalApp: "" },
      [["terminalApp", "expected null or the ID of a terminal app"]],
    ],
    [{ checkForUpdates: 1 }, [["checkForUpdates", "expected true or false"]]],
  ]
  for (const [fields, issues] of cases) {
    expect(issuesOf(fields)).toEqual(issues)
  }
})

it("rejects recent targets that are pasted, malformed, or the same target differing only in fingerprint", () => {
  const target = {
    source: { kind: "file", path: "/k", seal: "s1" },
    context: "dev",
    fingerprint: "f1",
    awsProfile: null,
  }
  expect(
    issuesOf({
      recentTargets: [
        target,
        { ...target, source: { kind: "text" } },
        null,
        {
          ...target,
          source: { ...target.source, seal: "s2" },
          fingerprint: "f2",
        },
        { ...target, awsProfile: "admin" },
      ],
    }),
  ).toEqual([
    ["recentTargets[1].source.kind", 'expected "default", "file" or "wsl"'],
    ["recentTargets[2]", "expected a connection target"],
    ["recentTargets[3]", "duplicate connection target"],
  ])
})

it("rejects errors in a WSL source with a location, and reads a missing seal as null", () => {
  const tabWith = (source: Record<string, unknown>) => ({
    tabs: [
      {
        target: {
          source: { kind: "wsl", ...source },
          context: "dev",
          fingerprint: null,
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
    ],
  })
  expect(issuesOf(tabWith({ distribution: "", path: "", seal: 1 }))).toEqual([
    [
      "tabs[0].target.source.distribution",
      "expected the name of a WSL distribution",
    ],
    ["tabs[0].target.source.path", "expected null or a file path"],
    ["tabs[0].target.source.seal", "expected null or a string"],
  ])
  const settings = parseSettingsFile(
    file({ ...CURRENT, ...tabWith({ distribution: "Ubuntu", path: null }) }),
    CURRENT_SCHEMA_VERSION,
  )
  expect(settings.tabs[0].target?.source).toEqual({
    kind: "wsl",
    distribution: "Ubuntu",
    path: null,
    seal: null,
  })
})

it("rejects errors in per-cluster values with their location", () => {
  const [cluster] = FULL.clusters
  const [forward] = cluster.forwards
  const kind = 'expected a group and a kind, like "apps/Deployment" or "/Pod"'
  expect(
    issuesOf({
      clusters: [
        cluster,
        {
          ...cluster,
          context: "",
          server: "",
          mark: { name: "", color: "red" },
        },
        cluster,
      ],
    }),
  ).toEqual([
    ["clusters[1].context", "expected a context name"],
    ["clusters[1].server", "expected the URL of an API server"],
    ["clusters[1].mark.name", "expected a name"],
    [
      "clusters[1].mark.color",
      'expected "teal", "blue", "violet", "pink" or "slate"',
    ],
    ["clusters[2]", "duplicate cluster"],
  ])
  expect(
    issuesOf({
      clusters: [
        {
          ...cluster,
          mark: "teal",
          namespaces: ["", "a", "a"],
          forwards: [
            forward,
            { ...forward },
            {
              namespace: "",
              target: { kind: "Service", name: "" },
              port: 0,
              localPort: 65536,
            },
            { ...forward, target: "web", port: "80", localPort: 1.5 },
          ],
          known: [
            { kind: "Pod", name: "" },
            { kind: "/Pod", namespace: "", name: "a" },
            { kind: "/Pod", namespace: "", name: "a" },
          ],
          temporaryPods: [
            { namespace: "", name: "", uid: "" },
            { namespace: "a", name: "a", uid: "u" },
            { namespace: "a", name: "b", uid: "u" },
          ],
        },
      ],
    }),
  ).toEqual(
    [
      ["mark", "expected null or an object"],
      ["namespaces[0]", "expected a namespace"],
      ["namespaces[2]", "duplicate namespace"],
      ["forwards[1]", "duplicate port forward"],
      ["forwards[2].namespace", "expected a namespace"],
      ["forwards[2].target.kind", kind],
      ["forwards[2].target.name", "expected a resource name"],
      ["forwards[2].port", "expected a port from 1 to 65535"],
      ["forwards[2].localPort", "expected a port from 1 to 65535, or null"],
      ["forwards[3].target", "expected an object"],
      ["forwards[3].port", "expected a port from 1 to 65535"],
      ["forwards[3].localPort", "expected a port from 1 to 65535, or null"],
      ["known[0].kind", kind],
      [
        "known[0].namespace",
        "expected a namespace, or an empty string for a cluster-scoped kind",
      ],
      ["known[0].name", "expected a resource name"],
      ["known[2]", "duplicate resource"],
      ["temporaryPods[0].namespace", "expected a namespace"],
      ["temporaryPods[0].name", "expected a resource name"],
      ["temporaryPods[0].uid", "expected a uid"],
      ["temporaryPods[2]", "duplicate pod"],
    ].map(([path, message]) => [`clusters[0].${path}`, message]),
  )
})

it("drops unknown fields at load, even nested, and does not write them out", () => {
  const extra = { token: "secret" }
  const [cluster] = FULL.clusters
  const text = file({
    ...CURRENT,
    ...FULL,
    recentTargets: [{ ...FULL.recentTargets[0], ...extra }],
    kubeconfigFolder: { ...FULL.kubeconfigFolder, ...extra },
    clusters: [
      {
        ...cluster,
        ...extra,
        mark: { ...cluster.mark, ...extra },
        forwards: cluster.forwards.map((forward) => ({ ...forward, ...extra })),
      },
    ],
    links: FULL.links.map((link) => ({ ...link, ...extra })),
  })
  const settings = parseSettingsFile(text, CURRENT_SCHEMA_VERSION)
  expect(settings).toEqual({
    ...FULL,
    recentTargets: [FULL.recentTargets[0]],
    clusters: [cluster],
  })
  expect(serializeSettings(settings, CURRENT_SCHEMA_VERSION)).not.toContain(
    "secret",
  )
})

it("does not reject lists over the limit; the tidied written body is always readable", () => {
  const [cluster] = FULL.clusters
  const many: Settings = {
    ...FULL,
    recentTargets: Array.from({ length: 9 }, (_, at) => ({
      ...FULL.recentTargets[0],
      context: `c${at}`,
    })),
    clusters: [
      {
        ...cluster,
        namespaces: Array.from({ length: 30 }, (_, at) => `n${at}`),
      },
    ],
  }
  const reread = (settings: Settings) =>
    parseSettingsFile(
      serializeSettings(settings, CURRENT_SCHEMA_VERSION),
      CURRENT_SCHEMA_VERSION,
    )
  expect(reread(many)).toEqual(many)

  // Lists every array twice and mixes in pasted entries too. Without tidying it would be rejected.
  const twice = <T>(items: T[]) => [...items, ...items]
  const messy: Settings = {
    ...many,
    savedSearches: twice(many.savedSearches),
    pinnedKinds: twice(many.pinnedKinds),
    collapsedCategories: twice(many.collapsedCategories),
    recentTargets: twice([
      { ...FULL.recentTargets[0], source: { kind: "text" } },
      ...many.recentTargets,
    ]),
    clusters: twice(
      many.clusters.map((entry) => ({
        ...entry,
        namespaces: twice(entry.namespaces),
        forwards: twice(entry.forwards),
        known: twice(entry.known),
        temporaryPods: twice(entry.temporaryPods),
      })),
    ),
    debugImages: twice(many.debugImages),
  }
  expect(() => reread(messy)).toThrow(SettingsFileError)
  const tidied = tidySettings(messy)
  expect(reread(tidied)).toEqual(tidied)
  expect(tidied.recentTargets).toHaveLength(5)
  expect(tidied.clusters[0].namespaces).toHaveLength(20)
})
