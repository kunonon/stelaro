import { expect, it } from "vitest"
import type { NamespaceScope } from "@/domain/manifest"
import { documentLabel, splitManifest } from "@/domain/manifest-documents"

const scope: NamespaceScope = {
  defaultNamespace: "team",
  contextSetsNamespace: true,
  namespaced: (_, kind) =>
    kind === "Namespace" ? false : kind === "ConfigMap" ? true : null,
}
const lines = (...text: string[]) => `${text.join("\n")}\n`
const configMap = (name: string, ...rest: string[]) =>
  lines(
    "apiVersion: v1",
    "kind: ConfigMap",
    "metadata:",
    `  name: ${name}`,
    "  namespace: app",
    ...rest,
  )
const split = (text: string) => {
  const { documents, empty } = splitManifest(text, scope)
  return {
    empty,
    rows: documents.map((document) => ({
      label: documentLabel(document),
      line: document.line,
      problems: document.problems.map(
        ({ severity, startLine, message }) =>
          `${severity} ${startLine} ${message}`,
      ),
    })),
  }
}
const row = (label: string, line: number, ...problems: string[]) => ({
  label,
  line,
  problems,
})

it("splits documents in written order, only counting empty and comment-only documents", () => {
  expect(
    split(
      `---\n${configMap("one")}---\n# only a comment\n---\n${configMap("two")}---\n`,
    ),
  ).toEqual({
    empty: 2,
    rows: [row("ConfigMap one", 2), row("ConfigMap two", 10)],
  })
  expect(split("")).toEqual({ empty: 0, rows: [] })
})

it("gives the same lines for a CRLF body", () => {
  const text = `${configMap("one")}---\n${configMap("two")}`
  expect(split(text.replace(/\n/g, "\r\n"))).toEqual(split(text))
})

it("a syntax error in one document does not make other documents unreadable", () => {
  const { rows } = split(
    `${configMap("one")}---\napiVersion: v1\nkind: [\n---\n${configMap("two")}`,
  )
  expect(rows.map(({ label }) => label)).toEqual([
    "ConfigMap one",
    "Document at line 7",
    "ConfigMap two",
  ])
  expect(rows[1].problems[0]).toMatch(/^error 9 /)
  expect(rows[2].problems).toEqual([])
})

it("reports problems of the second document by line in the whole body", () => {
  expect(
    split(
      `${configMap("one")}---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  labels: {}\n`,
    ).rows[1],
  ).toEqual(
    row(
      "ConfigMap (no name)",
      7,
      "error 9 metadata.name is required",
      'warning 9 metadata.namespace is not set, so this resource will be created in the "team" namespace (the namespace of the kubeconfig context).',
    ),
  )
})

const pod = (indent: string) => [
  `${indent}- apiVersion: v1`,
  `${indent}  kind: Pod`,
  `${indent}  metadata:`,
  `${indent}    name: web`,
  `${indent}    namespace: app`,
  `${indent}  spec:`,
  `${indent}    hostNetwork: true`,
  `${indent}    containers:`,
  `${indent}      - name: app`,
  `${indent}        image: nginx:1.27`,
  `${indent}- kind: ConfigMap`,
  `${indent}  metadata:`,
  `${indent}    name: app`,
  `${indent}    namespace: app`,
]

it.each([
  ["indented items", "  ", 0],
  ["unindented items", "", 0],
  ["a List in the second document", "  ", 6],
])(
  "splits a List with %s into single items and reports problems by the original body lines",
  (_, indent, above) => {
    const list = lines(
      "apiVersion: v1",
      "items:",
      ...pod(indent),
      "kind: List",
      "metadata:",
      '  resourceVersion: ""',
    )
    const text = above > 0 ? `${configMap("one")}---\n${list}` : list
    const { documents, empty } = splitManifest(text, scope)
    expect(empty).toBe(0)
    expect(split(text).rows.slice(above > 0 ? 1 : 0)).toEqual([
      row(
        "Pod web",
        above + 3,
        `warning ${above + 9} hostNetwork shares the node's network with the pod`,
      ),
      row(
        "ConfigMap app",
        above + 13,
        `error ${above + 13} apiVersion is required`,
      ),
    ])
    expect(documents[documents.length - 2].value).toEqual({
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "web", namespace: "app" },
      spec: {
        hostNetwork: true,
        containers: [{ name: "app", image: "nginx:1.27" }],
      },
    })
  },
)

it("counts a List without items as empty, without saying a name is required", () => {
  expect(split("apiVersion: v1\nkind: List\nitems: []\n")).toEqual({
    empty: 1,
    rows: [],
  })
  // A kind without items whose name ends in List is an ordinary resource.
  expect(
    split(
      "apiVersion: x.io/v1\nkind: AllowList\nmetadata:\n  name: a\n  namespace: b\n",
    ).rows,
  ).toEqual([row("AllowList a", 1)])
})

it("gives the same key to the same resource despite different versions and notation, and marks and notes duplicates", () => {
  const keys = (text: string) =>
    splitManifest(text, scope).documents.map(({ key }) => key)
  const hpa = (version: string, namespace: string) =>
    `apiVersion: autoscaling/${version}\nkind: HorizontalPodAutoscaler\nmetadata:\n  name: web\n${namespace}`
  expect(keys(hpa("v1", ""))).toEqual(keys(hpa("v2", "  namespace: team\n")))

  const twice = `${configMap("one")}---\n${configMap("one")}`
  expect(new Set(keys(twice)).size).toBe(2)
  expect(split(twice).rows[1].problems).toEqual([
    "warning 7 This is the same resource as the document at line 1",
  ])
})

it("reports a self-referencing anchor as an error without following the value", () => {
  const message = "error 1 An anchor in this document refers to itself"
  expect(split(`${configMap("one", "data: &x", "  a: *x")}`).rows).toEqual([
    row("Document at line 1", 1, message),
  ])
  // If a List has itself in items, splitting would never end.
  expect(
    split("&r\nkind: List\napiVersion: v1\nitems:\n  - *r\n").rows,
  ).toEqual([row("Document at line 2", 2, message.replace("1", "2"))])
})

const unsafe = (label: number) =>
  `error ${label} This integer is beyond ±9007199254740991, so this app can't handle it exactly and the value shown may already be rounded. Use kubectl to edit this resource.`
const item = (name: string, more = "") =>
  `{apiVersion: v1, kind: ConfigMap, metadata: {name: ${name}, namespace: app}${more}}`
const big = ", big: 9007199254740993"

it("reports a too large integer on its line, only in the document that has it", () => {
  const { rows } = split(
    `${configMap("one")}---\n${configMap("two", "big: 9007199254740993")}`,
  )

  expect(rows).toEqual([
    row("ConfigMap one", 1),
    row("ConfigMap two", 7, unsafe(12)),
  ])
})

it.each([
  ["items", ["items:", `- ${item("one")}`, `- ${item("two", big)}`], 5],
  [
    "a nested List",
    [
      "items:",
      "- apiVersion: v1",
      "  kind: List",
      "  items:",
      `  - ${item("one")}`,
      `  - ${item("two", big)}`,
    ],
    8,
  ],
  [
    "items that are an alias",
    ["x: &all", `- ${item("one")}`, `- ${item("two", big)}`, "items: *all"],
    5,
  ],
  [
    "an item that is an alias of a List",
    [
      "x: &list",
      "  kind: List",
      "  items:",
      `  - ${item("one")}`,
      `  - ${item("two", big)}`,
      "items: [*list]",
    ],
    7,
  ],
])(
  "reports a too large integer on the List item only (%s)",
  (_, body, line) => {
    const { rows } = split(lines("apiVersion: v1", "kind: List", ...body))

    expect(rows.map(({ label, problems }) => [label, problems])).toEqual([
      ["ConfigMap one", []],
      ["ConfigMap two", [unsafe(line)]],
    ])
  },
)

it("reports a too large integer on every item of a List that takes its items through <<", () => {
  const { rows } = split(
    lines(
      "apiVersion: v1",
      "kind: List",
      "x: &base",
      "  items:",
      `  - ${item("one")}`,
      `  - ${item("two", big)}`,
      "<<: *base",
    ),
  )

  expect(rows.map(({ problems }) => problems)).toEqual([
    [unsafe(6)],
    [unsafe(6)],
  ])
})

it("follows an alias in a List item to where the too large integer is written", () => {
  const { rows } = split(
    lines(
      "apiVersion: v1",
      "kind: List",
      "x: &big 9007199254740993",
      "items:",
      `- ${item("one")}`,
      `- ${item("two", ", big: *big")}`,
    ),
  )

  expect(rows.map(({ problems }) => problems)).toEqual([[], [unsafe(3)]])
})
