import { expect, it } from "vitest"
import { CURRENT_SCHEMA_VERSION } from "@/adapter/out/migrations"
import { parseSettingsFile } from "@/adapter/out/settings-file"

// Freezes the shapes (keys and values) written by past app versions as literal bodies and confirms
// they can still be read. Exact text (line breaks and indentation) is not promised.
// The bodies are not regenerated from the current code with serializeSettings or the like.
// Regenerating them would rewrite the tests along with a shape-breaking change, and nobody would
// notice that old files can no longer be read.
// In a release that changes the shape, add the body of the immediately preceding version here.
// Existing bodies are not rewritten.

// The values after loading of the fields added in 0.5.0. Write literals instead of building
// defaults from current code.
// When a field is added to the 0.5.0 shape, add it here too (the expectations below spread this).
const ADDED_IN_0_5_0 = {
  hideConsoleWindows: false,
  window: null,
  tabs: [],
  activeTab: 0,
}

// The values after loading of the fields added in 0.6.0. Written under the same rules.
const ADDED_IN_0_6_0 = {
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
}

it("reads a body 0.5.0 wrote (window, columns, 3 sources, a tab with no target); fingerprints and seals are unchanged", () => {
  const text = `{
  "schemaVersion": "0.5.0",
  "theme": "light",
  "rowDensity": "compact",
  "hideConsoleWindows": true,
  "columns": {
    "/v1/pods": [
      "Namespace",
      "Name",
      "Status"
    ]
  },
  "window": {
    "x": -1200,
    "y": 80,
    "width": 1280,
    "height": 800,
    "maximized": true
  },
  "tabs": [
    {
      "target": {
        "source": {
          "kind": "default"
        },
        "context": "dev",
        "fingerprint": "d3d6c95f1a88d7117dd1510a851c398319e189f2d2e4934b5d7f128526b7a335"
      }
    },
    {
      "target": {
        "source": {
          "kind": "file",
          "path": "/home/me/.kube/prod",
          "seal": "8d21c3a5e0f94b7786d1520ce3fa9b4467d8021fbe35ac90714e6d82f05b39ca"
        },
        "context": "arn:aws:eks:eu-west-1:123456789012:cluster/prod",
        "fingerprint": "c07e5b1d9a2f48638e7c10d4b6f35a92e81d074c5fb3a62990de48717c2b6f05"
      }
    },
    {
      "target": {
        "source": {
          "kind": "file",
          "path": "/home/me/.kube/stg",
          "seal": null
        },
        "context": "stg",
        "fingerprint": null
      }
    },
    {
      "target": {
        "source": {
          "kind": "text"
        },
        "context": "pasted",
        "fingerprint": null
      }
    },
    {
      "target": null
    }
  ],
  "activeTab": 1
}
`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_6_0,
    theme: "light",
    rowDensity: "compact",
    hideConsoleWindows: true,
    columns: { "/v1/pods": ["Namespace", "Name", "Status"] },
    window: { x: -1200, y: 80, width: 1280, height: 800, maximized: true },
    tabs: [
      {
        target: {
          source: { kind: "default" },
          context: "dev",
          fingerprint:
            "d3d6c95f1a88d7117dd1510a851c398319e189f2d2e4934b5d7f128526b7a335",
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
      {
        target: {
          source: {
            kind: "file",
            path: "/home/me/.kube/prod",
            seal: "8d21c3a5e0f94b7786d1520ce3fa9b4467d8021fbe35ac90714e6d82f05b39ca",
          },
          context: "arn:aws:eks:eu-west-1:123456789012:cluster/prod",
          fingerprint:
            "c07e5b1d9a2f48638e7c10d4b6f35a92e81d074c5fb3a62990de48717c2b6f05",
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
      {
        target: {
          source: { kind: "file", path: "/home/me/.kube/stg", seal: null },
          context: "stg",
          fingerprint: null,
          awsProfile: null,
        },
        search: null,
        view: "list",
      },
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
      { target: null, search: null, view: "list" },
    ],
    activeTab: 1,
  })
})

it("reads a body written by 0.4.0 (theme is system)", () => {
  const text = `{
  "schemaVersion": "0.4.0",
  "theme": "system",
  "rowDensity": "standard",
  "readOnly": false,
  "columns": {
    "/v1/pods": [
      "Namespace",
      "Name",
      "Status"
    ]
  }
}
`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_5_0,
    ...ADDED_IN_0_6_0,
    theme: "system",
    rowDensity: "standard",
    columns: { "/v1/pods": ["Namespace", "Name", "Status"] },
  })
})

it("reads a body written by 0.4.0 (theme is dark)", () => {
  const text = `{
  "schemaVersion": "0.4.0",
  "theme": "dark",
  "rowDensity": "compact",
  "readOnly": true,
  "columns": {}
}
`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_5_0,
    ...ADDED_IN_0_6_0,
    theme: "dark",
    rowDensity: "compact",
    columns: {},
  })
})

it("reads a body written by 0.3.0 as is, including the theme", () => {
  const text = `{
  "schemaVersion": "0.3.0",
  "theme": "dark",
  "rowDensity": "compact",
  "readOnly": true,
  "columns": { "/v1/pods": ["Name"] }
}`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_5_0,
    ...ADDED_IN_0_6_0,
    theme: "dark",
    rowDensity: "compact",
    columns: { "/v1/pods": ["Name"] },
  })
})

it("reads a body written by 0.2.0 with columns empty", () => {
  const text = `{
  "schemaVersion": "0.2.0",
  "theme": "light",
  "rowDensity": "compact",
  "readOnly": true
}
`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_5_0,
    ...ADDED_IN_0_6_0,
    theme: "light",
    rowDensity: "compact",
    columns: {},
  })
})

it("reads a body written by 0.1.0 with columns empty", () => {
  const text = `{
  "schemaVersion": "0.1.0",
  "theme": "light",
  "rowDensity": "compact"
}
`
  expect(parseSettingsFile(text, CURRENT_SCHEMA_VERSION)).toEqual({
    ...ADDED_IN_0_5_0,
    ...ADDED_IN_0_6_0,
    theme: "light",
    rowDensity: "compact",
    columns: {},
  })
})
