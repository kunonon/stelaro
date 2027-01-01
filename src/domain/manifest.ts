import {
  type Alias,
  type Document,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  type Pair,
  parseAllDocuments,
  stringify,
  type Tags,
  visit,
} from "yaml"
import { dataKindOf, dataSize, dataSizeProblem } from "@/domain/data-entries"
import { isRecord, list } from "@/domain/json"
import { RBAC_GROUP } from "@/domain/rbac"
import { apiVersionOf, type ResourceKind } from "@/domain/resource"
import { HIDDEN_VALUE, isSecretName } from "@/domain/secret-values"

// Reading, writing and validating manifests (YAML).
//
// They are read and written as YAML 1.1 to match how kubectl reads them. With the default (1.2),
// defaultMode: 0644 becomes decimal 644, and yes and on become strings. However, the 1.1 timestamp
// and base 60 (1:30) are excluded. kubectl (Go's YAML implementation) treats these as strings, so
// keeping them would send 2024-05-01 as a date-time string and 1:30 as the number 90.
const withoutTimeTags = (tags: Tags): Tags =>
  tags.filter(
    (tag) =>
      typeof tag === "string" ||
      !(tag.tag === "tag:yaml.org,2002:timestamp" || tag.format === "TIME"),
  )
export const YAML_OPTIONS = {
  version: "1.1",
  customTags: withoutTimeTags,
} as const

export type ProblemSeverity = "error" | "warning" | "info"

// One manifest problem. Lines and columns start at 1, and end points just past the range.
export interface ManifestProblem {
  severity: ProblemSeverity
  message: string
  // Whether it is a finding from checking against cluster definitions (schema.ts).
  fromSchema?: true
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

// One reason the API server rejected. problem is the location in the body. Null if it cannot be
// decided.
export interface ServerProblem {
  text: string
  problem: ManifestProblem | null
}

export interface ParsedManifest {
  // The value read. Null when there is a syntax error.
  value: unknown
  problems: ManifestProblem[]
}

export type Path = readonly (string | number)[]

export interface Finding {
  path: Path
  severity: ProblemSeverity
  message: string
}

function getIn(value: unknown, path: readonly string[]): unknown {
  let current = value
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

// Does not wrap long strings (same as kubectl get -o yaml). sortKeys makes the map key order
// consistent when comparing two bodies line by line.
export function toYaml(value: unknown, { sortKeys = false } = {}): string {
  return stringify(value, {
    ...YAML_OPTIONS,
    lineWidth: 0,
    sortMapEntries: sortKeys,
  })
}

// Clues for telling where a body without a namespace will be created. defaultNamespace is where it
// is created when omitted (the namespace of the connected context, or default).
// contextSetsNamespace is whether the kubeconfig context writes a namespace (it changes the
// explanation). namespaced is whether the body's apiVersion and kind are a namespaced kind; null if
// unknown.
export interface NamespaceScope {
  defaultNamespace: string
  contextSetsNamespace: boolean
  namespaced: (apiVersion: string, kind: string) => boolean | null
}

// Reads the body and returns syntax errors and findings about the content. Only when scope is
// passed (on creation) does it also tell where a body without a namespace will be created.
// checkFields returns findings from checking the read value against cluster definitions. This is
// for the editor that rewrites one resource, so with multiple documents separated by `---`, the
// second and later ones are errors (manifest-documents.ts reads multiple documents). If nothing
// follows a trailing `---`, it is not counted as a document.
export function parseManifest(
  text: string,
  scope?: NamespaceScope,
  checkFields?: (value: unknown) => Finding[],
): ParsedManifest {
  const { documents, problemAt } = readDocuments(text)
  const [document, ...following] = documents
  const rest = following.filter((doc) => !isEmptyDocument(doc))
  if (!document) {
    return {
      value: null,
      problems: [problemAt("error", "The manifest is empty", 0, 0)],
    }
  }
  const problems = syntaxProblems(document, problemAt)
  if (rest.length > 0) {
    const start = rest[0].range[0]
    problems.push(
      problemAt(
        "error",
        "Only one document per manifest is supported",
        start,
        lineEnd(text, start),
      ),
    )
  }
  if (problems.some((problem) => problem.severity === "error")) {
    return { value: null, problems }
  }

  const read = readValue(document)
  if ("error" in read) {
    problems.push(problemAt("error", read.error, 0, lineEnd(text, 0)))
    return { value: null, problems }
  }
  const { value } = read
  problems.push(
    ...integerProblems(document.contents, aliasTargets(document), problemAt),
    ...checkManifest(value, {
      scope,
      checkFields,
      locate: ({ path, severity, message }) =>
        problemAt(severity, message, ...rangeOf(document, path, text)),
    }),
  )
  return { value, problems }
}

export type ProblemAt = ReturnType<typeof readDocuments>["problemAt"]

export const syntaxProblems = (
  document: Document,
  problemAt: ProblemAt,
): ManifestProblem[] =>
  (["error", "warning"] as const).flatMap((severity) =>
    document[`${severity}s`].map(({ message, pos }) =>
      problemAt(severity, message, pos[0], pos[1]),
    ),
  )

// Whether the value contains itself (a body such as `a: &x {b: *x}`). It cannot be converted to
// JSON and sent, and checks that walk its contents would never end.
const isCircular = (value: unknown): boolean => {
  try {
    JSON.stringify(value)
    return false
  } catch {
    return true
  }
}

// The value of a document. For bodies that reference the same anchor many times, for example, yaml
// gives up expanding and throws. To avoid an exception during rendering, returns it as a sentence
// that can become a finding, like a syntax error.
export function readValue(
  document: Document,
): { value: unknown } | { error: string } {
  try {
    const value: unknown = document.toJS()
    return isCircular(value)
      ? { error: "An anchor in this document refers to itself" }
      : { value }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) }
  }
}

// The node each alias refers to: the last one before it with that anchor. Built once per document,
// because Alias.resolve walks the whole document on every call.
export function aliasTargets(document: Document): ReadonlyMap<Alias, unknown> {
  const anchors = new Map<string, unknown>()
  const targets = new Map<Alias, unknown>()
  visit(document, {
    Node: (_, node) => {
      if (isAlias(node)) targets.set(node, anchors.get(node.source))
      else if (node.anchor) anchors.set(node.anchor, node)
    },
  })
  return targets
}

// An integer as YAML 1.1 writes it: decimal, binary, octal or hexadecimal, with optional `_`.
const INTEGER = /^[-+]?(0b[01_]+|0x[0-9a-fA-F_]+|[0-9][0-9_]*)$/

// Integers that became a rounded number when read, and so would be changed by sending the value
// back. The text as written is checked, because a fraction or an exponent reads as the same number.
// Follows aliases, and reports each number once, where it is written. The message leaves out the
// number, which may be a Secret value.
export function integerProblems(
  node: unknown,
  targets: ReadonlyMap<Alias, unknown>,
  problemAt: ProblemAt,
): ManifestProblem[] {
  const problems: ManifestProblem[] = []
  const seen = new Set<unknown>()
  const walk = (from: unknown) => {
    if (!isNode(from) && !isPair(from)) return
    visit(from as Node, {
      Node: (_, found) => {
        if (seen.has(found)) return visit.SKIP
        seen.add(found)
        if (isAlias(found)) {
          walk(targets.get(found))
        } else if (
          isScalar(found) &&
          typeof found.value === "number" &&
          !Number.isSafeInteger(found.value) &&
          INTEGER.test(found.source ?? "") &&
          found.range
        ) {
          problems.push(
            problemAt(
              "error",
              "This integer is beyond ±9007199254740991, so this app can't handle it exactly and the value shown may already be rounded. Use kubectl to edit this resource.",
              found.range[0],
              found.range[1],
            ),
          )
        }
      },
    })
  }
  walk(node)
  return problems
}

// Checks the contents of one resource. locate turns the findings into places in the body.
export function checkManifest(
  value: unknown,
  {
    scope,
    checkFields,
    locate,
  }: {
    scope?: NamespaceScope
    checkFields?: (value: unknown) => Finding[]
    locate: (finding: Finding) => ManifestProblem
  },
): ManifestProblem[] {
  const checked = [
    ...checkStructure(value),
    ...checkSecurity(value),
    ...checkAggregation(value),
    ...checkDataSize(value),
    ...(scope ? checkNamespace(value, scope) : []),
  ]
  // Findings from checking against definitions are not stacked on fields that the checks above
  // reported, or on their parents. Ordered as written in the body.
  const isChecked = (path: Path) =>
    checked.some((finding) =>
      path.every((segment, at) => segment === finding.path[at]),
    )
  return [
    ...checked.map(locate),
    ...(checkFields?.(value) ?? [])
      .filter(({ path }) => !isChecked(path))
      .map((finding) => ({ ...locate(finding), fromSchema: true as const }))
      .sort((a, b) => a.startLine - b.startLine),
  ]
}

// Whether the total of ConfigMap and Secret values fits within the API server limit.
function checkDataSize(value: unknown): Finding[] {
  const kind = dataKindOf(value)
  const message = kind && dataSizeProblem(kind, dataSize(value))
  const field = ["data", "binaryData", "stringData"].find(
    (name) => isRecord(value) && name in value,
  )
  return message && field ? [{ path: [field], severity: "error", message }] : []
}

// Reads the body and returns it with a function that turns ranges in the body into line and column
// findings.
export function readDocuments(text: string) {
  const lines = new LineCounter()
  const documents = parseAllDocuments(text, {
    ...YAML_OPTIONS,
    lineCounter: lines,
    prettyErrors: false,
  })
  const problemAt = (
    severity: ProblemSeverity,
    message: string,
    start: number,
    end: number,
  ): ManifestProblem => {
    const from = lines.linePos(start)
    // A squiggle is invisible without width, so it covers at least 1 character.
    const to = lines.linePos(Math.max(end, start + 1))
    return {
      severity,
      message,
      startLine: from.line,
      startColumn: from.col,
      endLine: to.line,
      endColumn: to.col,
    }
  }
  return { documents, problemAt }
}

// Matches the API server's rejection reasons (details.causes of Status) with locations in the sent
// body. field arrives in the form spec.template.spec.containers[0].image, or data[b/c d] with keys
// in square brackets. If it can be followed partway (when a required field is missing), it points
// to where it got. If the first field is not in the body, no location is decided.
export function serverProblems(
  text: string,
  causes: readonly { field: string; message: string }[],
): ServerProblem[] {
  if (causes.length === 0) return []
  const { documents, problemAt } = readDocuments(text)
  const [document] = documents
  const value: unknown = document?.errors.length === 0 ? document.toJS() : null
  return causes.map(({ field, message }) => {
    const full =
      field === "" || message.startsWith(field)
        ? message
        : `${field}: ${message}`
    const path: (string | number)[] = []
    let current = value
    for (const [, bracketed, plain] of field.matchAll(
      /\[([^\]]*)\]|([^.[\]]+)/g,
    )) {
      // Inside square brackets is an index if the body side is an array, or a key if it is a map.
      const segment = Array.isArray(current)
        ? Number(bracketed ?? plain)
        : (bracketed ?? plain)
      const next = isRecord(current)
        ? current[segment]
        : Array.isArray(current)
          ? current[Number(segment)]
          : undefined
      if (path.length === 0 && next === undefined) break
      path.push(segment)
      current = next
    }
    if (!document || path.length === 0) return { text: full, problem: null }
    const [start, end] = rangeOf(document, path, text)
    return { text: full, problem: problemAt("error", full, start, end) }
  })
}

// Turns findings from checking against things outside the body (the cluster) after reading into
// locations in the body.
export function locateFindings(
  text: string,
  findings: readonly Finding[],
): ManifestProblem[] {
  if (findings.length === 0) return []
  const { documents, problemAt } = readDocuments(text)
  const [document] = documents
  if (!document) return []
  return findings.map(({ path, severity, message }) => {
    const [start, end] = rangeOf(document, path, text)
    return problemAt(severity, message, start, end)
  })
}

// A document with nothing written after `---` (the content of an empty document is a scalar with a
// null value).
export const isEmptyDocument = (doc: Document) =>
  doc.errors.length === 0 &&
  isScalar(doc.contents) &&
  doc.contents.value === null &&
  doc.contents.anchor == null &&
  doc.contents.tag == null

export const lineEnd = (text: string, from: number) => {
  const end = text.indexOf("\n", from)
  return end === -1 ? text.length : end
}

// Turns the location of a finding (the path to the value) into a range in the body. If it cannot be
// followed partway (such as when a required field is missing), it points to the last place reached.
export function rangeOf(
  document: Document,
  path: Path,
  text: string,
): [number, number] {
  let node: unknown = document.contents
  let pair: Pair | null = null
  for (const segment of path) {
    if (isMap(node)) {
      const found = node.items.find(
        (item) => isScalar(item.key) && item.key.value === segment,
      )
      if (!found) break
      pair = found
      node = found.value
    } else if (isSeq(node) && typeof segment === "number") {
      if (node.items[segment] === undefined) break
      pair = null
      node = node.items[segment]
    } else {
      break
    }
  }
  const key = pair && isNode(pair.key) ? pair.key.range : null
  const value = isNode(node) ? node.range : null
  // If there is one value, the squiggle covers the whole "key: value"; if the value is nested (a
  // map or sequence), only the key.
  if (key) return [key[0], value && !isCollection(node) ? value[1] : key[1]]
  if (value) {
    return [value[0], isCollection(node) ? lineEnd(text, value[0]) : value[1]]
  }
  return [0, lineEnd(text, 0)]
}

// Fields that resources of every kind need.
function checkStructure(value: unknown): Finding[] {
  if (!isRecord(value)) {
    return [
      {
        path: [],
        severity: "error",
        message:
          "A manifest must be a mapping with apiVersion, kind and metadata",
      },
    ]
  }
  const required: [string, string[]][] = [
    ["apiVersion", ["apiVersion"]],
    ["kind", ["kind"]],
    ["metadata.name", ["metadata", "name"]],
  ]
  return required.flatMap(([label, path]): Finding[] => {
    const found = getIn(value, path)
    return typeof found === "string" && found !== ""
      ? []
      : [
          {
            path,
            severity: "error",
            // Both creation and saving send by name (apply in Rust).
            message:
              label === "metadata.name" &&
              getIn(value, ["metadata", "generateName"]) !== undefined
                ? "metadata.name is required. metadata.generateName can't be used here"
                : `${label} is required`,
          },
        ]
  })
}

// Where a body without a namespace will be created. Rust's apply creates it in the namespace of the
// connected context (or default) when a namespaced kind has no metadata.namespace or it is an empty
// string (or not a string). Saving is not blocked (creating without writing it is common usage).
// Without apiVersion and kind, the structure check reports an error.
function checkNamespace(value: unknown, scope: NamespaceScope): Finding[] {
  if (!isRecord(value)) return []
  const { apiVersion, kind } = value
  if (
    typeof apiVersion !== "string" ||
    apiVersion === "" ||
    typeof kind !== "string" ||
    kind === ""
  ) {
    return []
  }
  const namespace = getIn(value, ["metadata", "namespace"])
  if (typeof namespace === "string" && namespace !== "") return []
  const namespaced = scope.namespaced(apiVersion, kind)
  if (namespaced === false) return []
  const target = `"${scope.defaultNamespace}" namespace`
  const path = ["metadata", "namespace"]
  if (namespaced === null) {
    return [
      {
        path,
        severity: "info",
        message: `metadata.namespace is not set. If ${kind} is namespaced, it will be created in the ${target}.`,
      },
    ]
  }
  const reason = scope.contextSetsNamespace
    ? "the namespace of the kubeconfig context"
    : "the kubeconfig context sets no namespace"
  return [
    {
      path,
      severity: "warning",
      message: `metadata.namespace is not set, so this resource will be created in the ${target} (${reason}).`,
    },
  ]
}

// Where the Pod definition (PodSpec) is for each kind.
const WORKLOAD_SPEC = ["spec", "template", "spec"]
const POD_SPEC_PATHS: Record<string, string[]> = {
  Pod: ["spec"],
  Deployment: WORKLOAD_SPEC,
  StatefulSet: WORKLOAD_SPEC,
  DaemonSet: WORKLOAD_SPEC,
  ReplicaSet: WORKLOAD_SPEC,
  ReplicationController: WORKLOAD_SPEC,
  Job: WORKLOAD_SPEC,
  CronJob: ["spec", "jobTemplate", ...WORKLOAD_SPEC],
}

const HOST_NAMESPACES = {
  hostNetwork: "network",
  hostPID: "process IDs",
  hostIPC: "IPC",
} as const

// Capabilities that the Pod Security Standards baseline allows adding.
export const BASELINE_CAPABILITIES: ReadonlySet<string> = new Set([
  "AUDIT_WRITE",
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "FSETID",
  "KILL",
  "MKNOD",
  "NET_BIND_SERVICE",
  "SETFCAP",
  "SETGID",
  "SETPCAP",
  "SETUID",
  "SYS_CHROOT",
])

// Reports unsafe settings, based on the Pod Security Standards. Reports only when a dangerous value
// is explicitly written, not fields left unwritten (at their defaults).
// ponytail: only Pod definitions are looked at. Overly broad RBAC permissions and the like are not.
export function checkSecurity(value: unknown): Finding[] {
  if (!isRecord(value) || typeof value.kind !== "string") return []
  const base = POD_SPEC_PATHS[value.kind]
  const spec = base && getIn(value, base)
  if (!base || !isRecord(spec)) return []

  const findings: Finding[] = []
  const add = (severity: ProblemSeverity, path: Path, message: string) =>
    findings.push({ path: [...base, ...path], severity, message })

  for (const [field, shared] of Object.entries(HOST_NAMESPACES)) {
    if (spec[field] === true) {
      add(
        "warning",
        [field],
        `${field} shares the node's ${shared} with the pod`,
      )
    }
  }
  list(spec.volumes).forEach((volume, index) => {
    if (isRecord(volume) && volume.hostPath != null) {
      add(
        "warning",
        ["volumes", index, "hostPath"],
        "hostPath mounts a directory of the node into the pod",
      )
    }
  })

  // Fields that can be written on both the whole Pod and a container.
  const checkUser = (context: unknown, path: Path) => {
    if (!isRecord(context)) return
    if (context.runAsUser === 0) {
      add("warning", [...path, "runAsUser"], "runAsUser: 0 runs as root")
    }
    if (context.runAsNonRoot === false) {
      add(
        "warning",
        [...path, "runAsNonRoot"],
        "runAsNonRoot: false allows running as root",
      )
    }
  }
  checkUser(spec.securityContext, ["securityContext"])

  for (const group of ["containers", "initContainers", "ephemeralContainers"]) {
    list(spec[group]).forEach((container, index) => {
      if (!isRecord(container)) return
      const at = (...rest: (string | number)[]): Path => [group, index, ...rest]
      const context = container.securityContext

      checkUser(context, at("securityContext"))
      if (isRecord(context)) {
        if (context.privileged === true) {
          add(
            "warning",
            at("securityContext", "privileged"),
            "Privileged containers have full access to the node",
          )
        }
        if (context.allowPrivilegeEscalation === true) {
          add(
            "warning",
            at("securityContext", "allowPrivilegeEscalation"),
            "allowPrivilegeEscalation lets a process gain more privileges than its parent",
          )
        }
        list(getIn(context, ["capabilities", "add"])).forEach((name, at2) => {
          if (
            typeof name === "string" &&
            !BASELINE_CAPABILITIES.has(name.toUpperCase())
          ) {
            add(
              "warning",
              at("securityContext", "capabilities", "add", at2),
              `Capability ${name} is not allowed by the baseline Pod Security Standard`,
            )
          }
        })
      }
      list(container.ports).forEach((port, at2) => {
        if (
          isRecord(port) &&
          typeof port.hostPort === "number" &&
          port.hostPort > 0
        ) {
          add(
            "warning",
            at("ports", at2, "hostPort"),
            "hostPort binds a port of the node",
          )
        }
      })
      list(container.env).forEach((entry, at2) => {
        if (
          isRecord(entry) &&
          typeof entry.name === "string" &&
          isSecretName(entry.name) &&
          typeof entry.value === "string" &&
          entry.value !== ""
        ) {
          add(
            "warning",
            at("env", at2, "value"),
            "This looks like a secret in plain text; reference a Secret with valueFrom.secretKeyRef",
          )
        }
      })
      if (typeof container.image === "string" && !isPinned(container.image)) {
        add(
          "info",
          at("image"),
          "The image tag is missing or latest; pin a version or a digest",
        )
      }
    })
  }
  return findings
}

// The control plane rewrites the rules of an aggregating ClusterRole, so hand-written ones do not
// remain.
function checkAggregation(value: unknown): Finding[] {
  if (
    !isRecord(value) ||
    value.kind !== "ClusterRole" ||
    !String(value.apiVersion).startsWith(`${RBAC_GROUP}/`) ||
    !isRecord(value.aggregationRule) ||
    list(value.rules).length === 0
  )
    return []
  return [
    {
      path: ["rules"],
      severity: "warning",
      message:
        "The control plane fills in rules from the ClusterRoles that aggregationRule selects. Edits to rules are overwritten.",
    },
  ]
}

// Whether the image is pinned by version or digest.
function isPinned(image: string): boolean {
  if (image.includes("@")) return true
  const name = image.slice(image.lastIndexOf("/") + 1)
  const tag = name.includes(":") ? name.slice(name.indexOf(":") + 1) : ""
  return tag !== "" && tag !== "latest"
}

// The manifest for showing and editing in the UI. Removes managedFields, which the API server
// manages (same as kubectl get -o yaml). Replacing without it leaves the values on the API server
// side.
export function editableManifest(object: unknown): unknown {
  if (!isRecord(object) || !isRecord(object.metadata)) return object
  const { managedFields: _, ...metadata } = object.metadata
  return { ...object, metadata }
}

// The annotation kubectl apply leaves. It is the whole previously applied body and can contain
// stringData in plaintext.
export const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration"

// Whether it is a core Secret. Decided by the kind of the detail pane (the body's kind is not
// looked at).
export function isSecretKind(kind: ResourceKind): boolean {
  return kind.group === "" && kind.kind === "Secret"
}

// Builds a body with Secret values masked for display. Keys remain so that it is clear which keys
// exist. All data and stringData values and the value of the last-applied-configuration annotation
// are masked. hidden is whether anything was masked. The original object is not rewritten.
export function maskSecretValues(object: unknown): {
  masked: unknown
  hidden: boolean
} {
  if (!isRecord(object)) return { masked: object, hidden: false }
  let hidden = false
  const hideAll = (values: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(values).map((key) => {
        hidden = true
        return [key, HIDDEN_VALUE]
      }),
    )
  const masked: Record<string, unknown> = { ...object }
  for (const field of ["data", "stringData"]) {
    const values = object[field]
    if (isRecord(values)) masked[field] = hideAll(values)
  }
  const metadata = object.metadata
  if (
    isRecord(metadata) &&
    isRecord(metadata.annotations) &&
    LAST_APPLIED in metadata.annotations
  ) {
    hidden = true
    masked.metadata = {
      ...metadata,
      annotations: { ...metadata.annotations, [LAST_APPLIED]: HIDDEN_VALUE },
    }
  }
  return { masked, hidden }
}

// spec and so on that make a body creatable by writing only the name. Example values (images,
// labels) are rewritten for use. Images have versions (the safety check reports unversioned
// images). Putting the same object in two places produces anchors and aliases (&a1, *a1) in YAML,
// so it is created anew each time.
const mainContainers = () => [{ name: "main", image: "nginx:1.27" }]
const exampleLabels = () => ({ app: "example" })
const templateBodies = (): Record<string, Record<string, unknown>> => ({
  "/Pod": { spec: { containers: mainContainers() } },
  "apps/Deployment": {
    spec: {
      replicas: 1,
      selector: { matchLabels: exampleLabels() },
      template: {
        metadata: { labels: exampleLabels() },
        spec: { containers: mainContainers() },
      },
    },
  },
  "/Service": {
    spec: { selector: exampleLabels(), ports: [{ port: 80, targetPort: 80 }] },
  },
  "/ConfigMap": { data: {} },
  // No example secret values are written.
  "/Secret": { type: "Opaque", stringData: {} },
  "batch/Job": {
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "main",
              image: "busybox:1.36",
              command: ["sh", "-c", "echo hello"],
            },
          ],
          restartPolicy: "Never",
        },
      },
    },
  },
})

// Templates for newly created resources. The name is left empty and shown as an error until
// written. Namespaced kinds get a namespace (that of the connected context, or default). Common
// kinds get spec and so on that make them creatable by writing only the name.
export function manifestTemplate(
  kind: ResourceKind,
  namespace: string,
): unknown {
  return {
    apiVersion: apiVersionOf(kind),
    kind: kind.kind,
    metadata: kind.namespaced ? { name: "", namespace } : { name: "" },
    ...templateBodies()[`${kind.group}/${kind.kind}`],
  }
}

// Whether the kind has a template with fixed contents.
export const hasTemplateBody = ({ group, kind }: ResourceKind) =>
  `${group}/${kind}` in templateBodies()

const IDENTITY: string[][] = [
  ["apiVersion"],
  ["kind"],
  ["metadata", "name"],
  ["metadata", "namespace"],
]

// Turns the edited content into a manifest for replacement. resourceVersion is always the value
// from loading, not the one written in the body. If someone else changed it after loading, the API
// server rejects the replacement. Even if the line is deleted from the body, it does not become an
// unconditional overwrite.
export function prepareUpdate(
  original: unknown,
  edited: unknown,
): { manifest: unknown } | { error: string } {
  if (!isRecord(edited) || !isRecord(edited.metadata)) {
    return { error: "A manifest must be a mapping with metadata" }
  }
  if (IDENTITY.some((path) => getIn(edited, path) !== getIn(original, path))) {
    return {
      error:
        "apiVersion, kind, name and namespace cannot be changed here; create a new resource instead",
    }
  }
  const resourceVersion = getIn(original, ["metadata", "resourceVersion"])
  return {
    manifest: { ...edited, metadata: { ...edited.metadata, resourceVersion } },
  }
}

// When re-reading while keeping edits, replaces only the metadata.resourceVersion value in the body
// with the re-read version, so that the version on screen matches the one prepareUpdate adds on
// save. Only the value text is replaced; the style (quotes), tags, comments and other lines are
// unchanged. When the body is unreadable, the line is missing, or the value is empty, an alias, a
// block scalar, anchored or tagged as non-string, the body is returned as is (when sending,
// prepareUpdate adds the re-read version in every case).
export function withReloadedResourceVersion(
  text: string,
  reloaded: unknown,
): string {
  const version = getIn(reloaded, ["metadata", "resourceVersion"])
  if (typeof version !== "string") return text
  const [document] = parseAllDocuments(text, YAML_OPTIONS)
  if (!document || document.errors.length > 0) return text
  const entry = (node: unknown, key: string) =>
    isMap(node)
      ? node.items.find((item) => isScalar(item.key) && item.key.value === key)
          ?.value
      : undefined
  const scalar = entry(entry(document.contents, "metadata"), "resourceVersion")
  if (!isScalar(scalar) || !scalar.range) return text
  const [start, end] = scalar.range
  const type = scalar.type
  // An anchored value is not replaced, because it would also change other fields that reference it
  // by alias (*v).
  if (
    start === end ||
    scalar.anchor ||
    !(type === "PLAIN" || type === "QUOTE_SINGLE" || type === "QUOTE_DOUBLE")
  ) {
    return text
  }
  // Writing a value that looks like a number as plain would read it as a number, so yaml quotes it
  // then.
  const written = stringify(version, {
    ...YAML_OPTIONS,
    defaultStringType: type,
    lineWidth: 0,
  }).replace(/\n$/, "")
  const replaced = text.slice(0, start) + written + text.slice(end)
  // With a non-string tag (such as !!int), the replaced value cannot be read as the version string.
  // If re-reading does not give the same string as the version, it is not replaced.
  const [check] = parseAllDocuments(replaced, YAML_OPTIONS)
  const read = check
    ? entry(entry(check.contents, "metadata"), "resourceVersion")
    : undefined
  return check?.errors.length === 0 && isScalar(read) && read.value === version
    ? replaced
    : text
}
