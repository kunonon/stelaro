import { describe, expect, it } from "vitest"
import {
  editableManifest,
  isSecretKind,
  manifestTemplate,
  maskSecretValues,
  type NamespaceScope,
  parseManifest,
  prepareUpdate,
  serverProblems,
  toYaml,
  withReloadedResourceVersion,
} from "@/domain/manifest"
import { RESOURCE_CATEGORIES } from "@/domain/resource"
import { HIDDEN_VALUE } from "@/domain/secret-values"

// Formats problems as "severity line:column-line:column message" so that locations are easy to
// check.
const summary = (text: string) =>
  parseManifest(text).problems.map(
    (problem) =>
      `${problem.severity} ${problem.startLine}:${problem.startColumn}-${problem.endLine}:${problem.endColumn} ${problem.message}`,
  )

const POD = `apiVersion: v1
kind: Pod
metadata:
  name: demo
spec:
  containers:
    - name: app
      image: nginx:1.27
`

it("a manifest without problems is readable as a value and has no findings", () => {
  const parsed = parseManifest(POD)

  expect(parsed.problems).toEqual([])
  expect(parsed.value).toMatchObject({
    kind: "Pod",
    metadata: { name: "demo" },
  })
})

it("reads as YAML 1.1 like kubectl (octal and yes / on)", () => {
  const { value } = parseManifest(
    "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\nmode: 0644\nenabled: yes\n",
  )

  expect(value).toMatchObject({ mode: 420, enabled: true })
  // When writing out, strings such as yes or 0644 are quoted so that they are not re-read as
  // another type.
  expect(toYaml({ a: "yes", b: "0644", c: 420 })).toBe(
    'a: "yes"\nb: "0644"\nc: 420\n',
  )
})

it("reads unquoted dates and 1:30 as strings, not as date-times or base 60", () => {
  const { value } = parseManifest(
    "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n  annotations:\n    released: 2024-05-01\ndata:\n  window: 1:30\n  at: 2024-05-01T10:20:30Z\n  ratio: 1:30.5\n  mode: 0644\n",
  )

  expect(value).toMatchObject({
    metadata: { annotations: { released: "2024-05-01" } },
    data: {
      window: "1:30",
      at: "2024-05-01T10:20:30Z",
      ratio: "1:30.5",
      // Octal is still read as in 1.1.
      mode: 420,
    },
  })
  // Re-reading a written date-time string keeps it a string.
  const { value: again } = parseManifest(toYaml(value))
  expect(again).toEqual(value)
})

it("does not wrap long strings", () => {
  const long = "word ".repeat(40).trim()

  expect(toYaml({ note: long })).toBe(`note: ${long}\n`)
})

it("turns a syntax error into an error with a location and returns no value", () => {
  const parsed = parseManifest("metadata:\n  name: demo\n bad: [1, 2\n")

  expect(parsed.value).toBeNull()
  expect(parsed.problems.length).toBeGreaterThan(0)
  expect(parsed.problems.every((problem) => problem.severity === "error")).toBe(
    true,
  )
  expect(parsed.problems[0].startLine).toBe(3)
})

it("makes an empty body and second or later documents errors", () => {
  expect(summary("")).toEqual(["error 1:1-1:2 The manifest is empty"])
  expect(summary(`${POD}---\nkind: Pod\n`)).toEqual([
    // Points to the separator line (---).
    "error 9:1-9:4 Only one document per manifest is supported",
  ])
})

it("does not count a second document when nothing follows a trailing ---", () => {
  expect(summary(`${POD}---\n`)).toEqual([])
  expect(summary(`${POD}---`)).toEqual([])
  expect(summary(`${POD}---\n# end\n`)).toEqual([])
  expect(parseManifest(`${POD}---\n`).value).toMatchObject({ kind: "Pod" })
  // A second document with content is still an error even with a --- after it.
  expect(summary(`${POD}---\nkind: Pod\n---\n`)).toEqual([
    "error 9:1-9:4 Only one document per manifest is supported",
  ])
})

it("returns a body that cannot be expanded because it references the same anchor too often as an error, not an exception", () => {
  const head = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n"
  const refs = (count: number) =>
    `${head}base: &a x\nitems:\n${"  - *a\n".repeat(count)}`

  expect(parseManifest(refs(10)).problems).toEqual([])
  const parsed = parseManifest(refs(200))
  expect(parsed.value).toBeNull()
  expect(parsed.problems).toHaveLength(1)
  expect(parsed.problems[0]).toMatchObject({
    severity: "error",
    message: expect.stringContaining("alias"),
    startLine: 1,
  })
})

it("points to the last place reached when a required field is missing", () => {
  expect(summary("kind: Pod\nmetadata:\n  labels: {}\n")).toEqual([
    // apiVersion has nothing to follow to, so it points to the first line.
    "error 1:1-1:10 apiVersion is required",
    // metadata exists, so it points to that key.
    "error 2:1-2:9 metadata.name is required",
  ])
  expect(summary("- a\n- b\n")).toEqual([
    "error 1:1-1:4 A manifest must be a mapping with apiVersion, kind and metadata",
  ])
})

it("reports unsafe settings at the location of the field", () => {
  const text = `apiVersion: v1
kind: Pod
metadata:
  name: risky
spec:
  hostNetwork: true
  securityContext:
    runAsUser: 0
  volumes:
    - name: host
      hostPath:
        path: /
  containers:
    - name: app
      image: nginx:latest
      securityContext:
        privileged: true
        allowPrivilegeEscalation: true
        capabilities:
          add: [NET_BIND_SERVICE, SYS_ADMIN]
      ports:
        - containerPort: 80
          hostPort: 80
      env:
        - name: DB_PASSWORD
          value: hunter2
        - name: DB_HOST
          value: db
`

  expect(summary(text)).toEqual([
    "warning 6:3-6:20 hostNetwork shares the node's network with the pod",
    // For fields with nested values, it points only to the key.
    "warning 11:7-11:15 hostPath mounts a directory of the node into the pod",
    "warning 8:5-8:17 runAsUser: 0 runs as root",
    "warning 17:9-17:25 Privileged containers have full access to the node",
    "warning 18:9-18:39 allowPrivilegeEscalation lets a process gain more privileges than its parent",
    // For a value inside a sequence, it points only to that value. NET_BIND_SERVICE, allowed by
    // baseline, is not reported.
    "warning 20:35-20:44 Capability SYS_ADMIN is not allowed by the baseline Pod Security Standard",
    "warning 23:11-23:23 hostPort binds a port of the node",
    "warning 26:11-26:25 This looks like a secret in plain text; reference a Secret with valueFrom.secretKeyRef",
    "info 15:7-15:26 The image tag is missing or latest; pin a version or a digest",
  ])
})

it("also reports initContainers, Pod-wide settings and lowercase capabilities at the location of the field", () => {
  const text = `apiVersion: v1
kind: Pod
metadata:
  name: risky
spec:
  hostPID: true
  hostIPC: true
  securityContext:
    runAsNonRoot: false
  initContainers:
    - name: init
      image: busybox:1.36
      securityContext:
        privileged: true
        runAsNonRoot: false
        capabilities:
          add: [sys_admin, net_bind_service]
  containers:
    - name: app
      image: nginx:1.27
      ports:
        - containerPort: 80
          hostPort: 0
      env:
        - name: DB_PASSWORD
          valueFrom:
            secretKeyRef: { name: db, key: password }
        - name: API_TOKEN
          value: ""
`

  expect(summary(text)).toEqual([
    "warning 6:3-6:16 hostPID shares the node's process IDs with the pod",
    "warning 7:3-7:16 hostIPC shares the node's IPC with the pod",
    "warning 9:5-9:24 runAsNonRoot: false allows running as root",
    "warning 15:9-15:28 runAsNonRoot: false allows running as root",
    "warning 14:9-14:25 Privileged containers have full access to the node",
    // Matched against the baseline list even in lowercase. net_bind_service is allowed.
    "warning 17:17-17:26 Capability sys_admin is not allowed by the baseline Pod Security Standard",
  ])
})

it("does not treat names that point to a value's location or a reference as plaintext secrets, even if they look secret", () => {
  const withEnv = (...names: string[]) =>
    `${POD}      env:\n${names.map((name) => `        - name: ${name}\n          value: v\n`).join("")}`
  const flagged = (...names: string[]) =>
    summary(withEnv(...names)).filter((line) => line.includes("secret"))

  expect(
    flagged(
      "POSTGRES_PASSWORD_FILE",
      "TOKEN_URL",
      "SECRET_NAME_REF",
      "API_KEY_ID",
      "PASSENGER_COUNT",
      "BYPASS_CACHE",
      "PASS_THROUGH_HEADERS",
    ),
  ).toEqual([])
  // Names whose value is the secret itself are still reported.
  expect(
    flagged(
      "DB_PASS",
      "GITHUB_TOKEN",
      "client_secret",
      "API_KEY",
      "GPG_PASSPHRASE",
    ),
  ).toHaveLength(5)
})

it("looks at the Pod definition inside the template for Deployment and CronJob", () => {
  const container = (indent: string) =>
    `${indent}containers:\n${indent}  - name: app\n${indent}    image: registry.example.com:5000/team/app\n`
  const deployment = `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  template:\n    spec:\n${container("      ")}`
  const cronJob = `apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  name: nightly\nspec:\n  jobTemplate:\n    spec:\n      template:\n        spec:\n${container("          ")}`

  // A registry port (:5000) is not mistaken for an image tag.
  expect(summary(deployment)).toEqual([
    "info 10:11-10:52 The image tag is missing or latest; pin a version or a digest",
  ])
  expect(summary(cronJob)).toEqual([
    "info 12:15-12:56 The image tag is missing or latest; pin a version or a digest",
  ])
})

it("does not report images pinned by version or digest, or kinds without a Pod", () => {
  const pinned = POD.replace("nginx:1.27", "nginx@sha256:0123abcd")
  const configMap =
    "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\ndata:\n  hostNetwork: 'true'\n"

  // For kinds without a Pod definition, dangerous values in spec are not looked at.
  const widget =
    "apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: a\nspec:\n  hostNetwork: true\n  containers:\n    - name: a\n      image: x\n      securityContext:\n        privileged: true\n"

  expect(summary(pinned)).toEqual([])
  expect(summary(configMap)).toEqual([])
  expect(summary(widget)).toEqual([])
})

it("removes only managedFields from the manifest for editing", () => {
  const object = {
    kind: "Pod",
    metadata: { name: "a", resourceVersion: "7", managedFields: [{}] },
  }

  expect(editableManifest(object)).toEqual({
    kind: "Pod",
    metadata: { name: "a", resourceVersion: "7" },
  })
  // The original value is not rewritten.
  expect(object.metadata.managedFields).toEqual([{}])
})

it("fits the template to the kind, adding no namespace to kinds without one", () => {
  const kinds = RESOURCE_CATEGORIES.flatMap((category) => category.kinds)
  const find = (label: string) => {
    const found = kinds.find((kind) => kind.label === label)
    if (!found) throw new Error(label)
    return found
  }

  expect(manifestTemplate(find("Deployments"), "default")).toMatchObject({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "", namespace: "default" },
  })
  expect(manifestTemplate(find("Namespaces"), "default")).toEqual({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: { name: "" },
  })
})

it("always puts the resourceVersion from loading, not from the body, on a replacement", () => {
  const original = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "a", namespace: "default", resourceVersion: "7" },
    data: { color: "red" },
  }
  // The user deleted or rewrote the resourceVersion line.
  const removed = {
    ...original,
    metadata: { name: "a", namespace: "default" },
    data: { color: "blue" },
  }
  const rewritten = {
    ...removed,
    metadata: { ...removed.metadata, resourceVersion: "999" },
  }

  for (const edited of [removed, rewritten]) {
    expect(prepareUpdate(original, edited)).toEqual({
      manifest: {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "a", namespace: "default", resourceVersion: "7" },
        data: { color: "blue" },
      },
    })
  }
})

describe("writes the resourceVersion of the re-read version into the body", () => {
  const RELOADED = { metadata: { name: "a", resourceVersion: "9" } }

  it("replaces only the value text, leaving comments, indentation, resourceVersion elsewhere and line endings unchanged", () => {
    const before = [
      "# leading comment",
      "apiVersion: v1",
      "kind: ConfigMap",
      "metadata:",
      "    name: a",
      '    resourceVersion: "7"   # trailing comment',
      "    annotations:",
      '      note: "resourceVersion: \\"7\\""',
      "spec:",
      "  template:",
      "    metadata:",
      '      resourceVersion: "7"',
      "",
    ]
    const after = [...before]
    after[5] = '    resourceVersion: "9"   # trailing comment'
    expect(withReloadedResourceVersion(before.join("\n"), RELOADED)).toBe(
      after.join("\n"),
    )
    expect(withReloadedResourceVersion(before.join("\r\n"), RELOADED)).toBe(
      after.join("\r\n"),
    )
  })

  it("keeps the quoting style, string tags and flow style", () => {
    const cases: [string, string][] = [
      [
        "metadata:\n  resourceVersion: '7'\n",
        "metadata:\n  resourceVersion: '9'\n",
      ],
      [
        "metadata:\n  resourceVersion: !!str '7'\n",
        "metadata:\n  resourceVersion: !!str '9'\n",
      ],
      [
        'metadata: {name: a, resourceVersion: "7"}\n',
        'metadata: {name: a, resourceVersion: "9"}\n',
      ],
    ]
    for (const [before, after] of cases) {
      expect(withReloadedResourceVersion(before, RELOADED)).toBe(after)
    }
  })

  it("quotes a plain-written value if the version looks like a number, so it stays readable as a string", () => {
    const text = "metadata:\n  resourceVersion: 7\n"
    expect(withReloadedResourceVersion(text, RELOADED)).toBe(
      'metadata:\n  resourceVersion: "9"\n',
    )
    expect(
      withReloadedResourceVersion(text, {
        metadata: { resourceVersion: "abc" },
      }),
    ).toBe("metadata:\n  resourceVersion: abc\n")
    expect(
      parseManifest(withReloadedResourceVersion(text, RELOADED)).value,
    ).toEqual({ metadata: { resourceVersion: "9" } })
  })

  it("does not change a single character of the body when it cannot replace", () => {
    for (const text of [
      // The line is missing.
      "metadata:\n  name: a\n",
      // Unreadable.
      'metadata:\n  resourceVersion: "7"\n  name: [oops\n',
      // metadata is not a map.
      "metadata: a\n",
      // An empty value, an alias, a block scalar.
      "metadata:\n  resourceVersion:\n  name: a\n",
      'x: &v "7"\nmetadata:\n  resourceVersion: *v\n',
      "metadata:\n  resourceVersion: |\n    7\n  name: a\n",
      // A value with an anchor (replacing it would also change other fields that reference it by
      // alias).
      'metadata:\n  resourceVersion: &v "7"\n  labels:\n    copy: *v\n',
      // A non-string tag (the replaced value cannot be read as the version string).
      "metadata:\n  resourceVersion: !!int 7\n",
      // The body is empty.
      "",
    ]) {
      expect(withReloadedResourceVersion(text, RELOADED)).toBe(text)
    }
    // The re-read source has no version.
    const text = 'metadata:\n  resourceVersion: "7"\n'
    expect(withReloadedResourceVersion(text, { metadata: {} })).toBe(text)
  })

  it("replaces only the first document when there are several", () => {
    expect(
      withReloadedResourceVersion(
        'metadata:\n  resourceVersion: "7"\n---\nmetadata:\n  resourceVersion: "7"\n',
        RELOADED,
      ),
    ).toBe(
      'metadata:\n  resourceVersion: "9"\n---\nmetadata:\n  resourceVersion: "7"\n',
    )
  })
})

it("does not treat an edit changing apiVersion, kind, name or namespace as a replacement", () => {
  const original = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "a", namespace: "default", resourceVersion: "7" },
  }

  for (const edited of [
    { ...original, apiVersion: "v2" },
    { ...original, kind: "Secret" },
    { ...original, metadata: { ...original.metadata, name: "b" } },
    { ...original, metadata: { ...original.metadata, namespace: "other" } },
    "text",
  ]) {
    expect(prepareUpdate(original, edited)).toHaveProperty("error")
  }
})

const kindNamed = (name: string) => {
  const found = RESOURCE_CATEGORIES.flatMap((category) => category.kinds).find(
    (kind) => kind.kind === name,
  )
  if (!found) throw new Error(name)
  return found
}

it("uses the passed namespace (that of the connected context) as the template namespace", () => {
  expect(manifestTemplate(kindNamed("ConfigMap"), "team-a")).toMatchObject({
    metadata: { name: "", namespace: "team-a" },
  })
})

it("the 6 common kind templates produce no errors, warnings or hints once a name is written", () => {
  for (const name of [
    "Pod",
    "Deployment",
    "Service",
    "ConfigMap",
    "Secret",
    "Job",
  ]) {
    const text = toYaml(manifestTemplate(kindNamed(name), "default"))
    expect(text).toContain('name: ""')
    // Reusing the same object produces anchors and aliases (&a1, *a1).
    expect(text).not.toMatch(/[&*]a\d/)
    expect(
      parseManifest(text.replace('name: ""', "name: web")).problems,
      name,
    ).toEqual([])
  }
  // No example secret values are written.
  expect(manifestTemplate(kindNamed("Secret"), "default")).toMatchObject({
    type: "Opaque",
    stringData: {},
  })
  expect(manifestTemplate(kindNamed("Pod"), "default")).toMatchObject({
    spec: { containers: [{ name: "main", image: "nginx:1.27" }] },
  })
})

describe("where a body without a namespace is created", () => {
  const scope = (
    namespaced: boolean | null,
    contextSetsNamespace = true,
  ): NamespaceScope => ({
    defaultNamespace: contextSetsNamespace ? "team-a" : "default",
    contextSetsNamespace,
    namespaced: () => namespaced,
  })
  const body = (namespaceLine: string) =>
    `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n${namespaceLine}`
  const problems = (text: string, given?: NamespaceScope) =>
    parseManifest(text, given).problems.map(
      (problem) =>
        `${problem.severity} ${problem.startLine}:${problem.startColumn} ${problem.message}`,
    )

  it("warns that it will be created in the context namespace when a namespaced kind omits it", () => {
    expect(problems(body(""), scope(true))).toEqual([
      'warning 3:1 metadata.namespace is not set, so this resource will be created in the "team-a" namespace (the namespace of the kubeconfig context).',
    ])
    expect(problems(body(""), scope(true, false))).toEqual([
      'warning 3:1 metadata.namespace is not set, so this resource will be created in the "default" namespace (the kubeconfig context sets no namespace).',
    ])
  })

  it("treats an empty namespace the same as omitted and points to that line", () => {
    expect(problems(body('  namespace: ""\n'), scope(true))).toEqual([
      'warning 5:3 metadata.namespace is not set, so this resource will be created in the "team-a" namespace (the namespace of the kubeconfig context).',
    ])
  })

  it("gives a hint for kinds not known to be namespaced or not", () => {
    expect(problems(body(""), scope(null))).toEqual([
      'info 3:1 metadata.namespace is not set. If Widget is namespaced, it will be created in the "team-a" namespace.',
    ])
  })

  it("shows nothing for non-namespaced kinds, bodies with a namespace or when no scope is passed", () => {
    expect(problems(body(""), scope(false))).toEqual([])
    for (const known of [true, null, false]) {
      expect(problems(body("  namespace: shop\n"), scope(known))).toEqual([])
    }
    expect(problems(body(""))).toEqual([])
  })

  it("does not block saving", () => {
    expect(
      parseManifest(body(""), scope(true)).problems.some(
        (problem) => problem.severity === "error",
      ),
    ).toBe(false)
  })
})

describe("masks Secret values", () => {
  const secret = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: {
      name: "db",
      annotations: {
        "kubectl.kubernetes.io/last-applied-configuration":
          '{"stringData":{"password":"plain"}}',
        team: "a",
      },
    },
    type: "Opaque",
    data: { password: "cGxhaW4=", user: "YWRtaW4=" },
    stringData: { token: "plain" },
  }

  it("masks data and stringData values and the last-applied-configuration annotation, leaving keys and other fields unchanged", () => {
    const before = structuredClone(secret)
    const { masked, hidden } = maskSecretValues(secret)
    expect(hidden).toBe(true)
    expect(masked).toEqual({
      ...secret,
      metadata: {
        name: "db",
        annotations: {
          "kubectl.kubernetes.io/last-applied-configuration": HIDDEN_VALUE,
          team: "a",
        },
      },
      data: { password: HIDDEN_VALUE, user: HIDDEN_VALUE },
      stringData: { token: HIDDEN_VALUE },
    })
    // The original object is not rewritten.
    expect(secret).toEqual(before)
  })

  it("hidden is false when there is nothing to mask, and before loading (null) is returned as is", () => {
    expect(
      maskSecretValues({ kind: "Secret", metadata: { name: "a" }, data: {} }),
    ).toEqual({
      masked: { kind: "Secret", metadata: { name: "a" }, data: {} },
      hidden: false,
    })
    expect(maskSecretValues(null)).toEqual({ masked: null, hidden: false })
  })

  it("masks only the core Secret", () => {
    expect(isSecretKind(kindNamed("Secret"))).toBe(true)
    expect(isSecretKind(kindNamed("ConfigMap"))).toBe(false)
    expect(isSecretKind({ ...kindNamed("Secret"), group: "example.com" })).toBe(
      false,
    )
  })
})

describe("the location of the reason the API server rejected", () => {
  const TEXT = `spec:
  replicas: -1
  template:
    spec:
      containers:
        - name: app
          image: ""
data:
  b/c d: 1
`
  const places = (field: string, message = "Invalid value") =>
    serverProblems(TEXT, [{ field, message }]).map(({ text, problem }) =>
      problem ? `${problem.startLine}:${problem.startColumn} ${text}` : text,
    )

  // The form of field is exactly as in responses from the development cluster (k3s 1.37).
  it.each([
    ["spec.replicas", "2:3 spec.replicas: Invalid value"],
    [
      "spec.template.spec.containers[0].image",
      "7:11 spec.template.spec.containers[0].image: Invalid value",
    ],
    ["data[b/c d]", "9:3 data[b/c d]: Invalid value"],
    // When a required field is missing, it points to the parent that was reached.
    ["spec.selector", "1:1 spec.selector: Invalid value"],
    [
      "spec.template.spec.containers[0].ports[0].name",
      "6:11 spec.template.spec.containers[0].ports[0].name: Invalid value",
    ],
  ])("%s", (field, expected) => {
    expect(places(field)).toEqual([expected])
  })

  it("decides no location for fields not in the body, <nil> and reasons without a place", () => {
    expect(places("metadata.name")).toEqual(["metadata.name: Invalid value"])
    expect(places("<nil>")).toEqual(["<nil>: Invalid value"])
    expect(places("", "denied by policy")).toEqual(["denied by policy"])
    expect(serverProblems("a: [", [{ field: "a", message: "b" }])).toEqual([
      { text: "a: b", problem: null },
    ])
  })
})

it("warns of overwriting only for rules of an aggregating ClusterRole", () => {
  const text = (apiVersion: string, rules: string, aggregation = true) =>
    [
      `apiVersion: ${apiVersion}`,
      "kind: ClusterRole",
      "metadata:",
      "  name: monitoring",
      ...(aggregation
        ? ["aggregationRule:", "  clusterRoleSelectors: []"]
        : []),
      `rules: ${rules}`,
    ].join("\n")
  const RBAC = "rbac.authorization.k8s.io/v1"
  const RULES = "[{ verbs: [get] }]"
  expect(parseManifest(text(RBAC, RULES)).problems).toMatchObject([
    {
      severity: "warning",
      message: expect.stringContaining("Edits to rules are overwritten."),
      startLine: 7,
    },
  ])
  // No hand-written rules, not aggregating, and a different kind with the same name.
  expect(parseManifest(text(RBAC, "[]")).problems).toEqual([])
  expect(parseManifest(text(RBAC, RULES, false)).problems).toEqual([])
  expect(parseManifest(text("example.com/v1", RULES)).problems).toEqual([])
})

describe("integers too large to keep exactly", () => {
  const MESSAGE =
    "This integer is beyond ±9007199254740991, so this app can't handle it exactly and the value shown may already be rounded. Use kubectl to edit this resource."
  const widget = (...spec: string[]) =>
    `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: web\n${spec.join("\n")}\n`
  const at = (text: string) =>
    parseManifest(text).problems.map(
      ({ severity, message, startLine, startColumn, endColumn }) => {
        expect([severity, message]).toEqual(["error", MESSAGE])
        return `${startLine}:${startColumn}-${endColumn}`
      },
    )

  it.each([
    ["as written", "9223372036854775807", "9007199254740993"],
    ["already rounded", "9223372036854776000", "9007199254740992"],
  ])("are errors on their lines (%s)", (_, maxBytes, id) => {
    const text = widget(
      "spec:",
      `  maxBytes: ${maxBytes}`,
      `  id: ${id}`,
      "  note: a",
    )

    expect(at(text)).toEqual(["6:13-32", "7:7-23"])
    expect(parseManifest(text).value).toMatchObject({ spec: { note: "a" } })
  })

  it.each([
    "9007199254740992",
    "-9007199254740992",
    "+9007199254740993",
    "0x20000000000001",
    "-0b100000000000000000000000000000000000000000000000000001",
    "0400000000000000001",
    "089007199254740993",
    "9_007_199_254_740_993",
    '!!int "9007199254740993"',
  ])("include %s", (written) => {
    expect(at(widget(`big: ${written}`))).toHaveLength(1)
  })

  it.each([
    "9007199254740991",
    "-9007199254740991",
    '"9223372036854775807"',
    "'9223372036854775807'",
    "!!str 9223372036854775807",
    "9223372036854775807.0",
    "1e21",
    "1.5",
  ])("do not include %s", (written) => {
    expect(at(widget(`big: ${written}`))).toEqual([])
  })

  it("include map keys", () => {
    expect(at(widget("ids:", "  9007199254740993: a"))).toEqual(["6:3-19"])
  })

  it("are reported once where written, however often an alias refers to them", () => {
    expect(
      at(widget("a: &big 9007199254740993", "b: *big", "c: *big")),
    ).toEqual(["5:9-25"])
  })
})
