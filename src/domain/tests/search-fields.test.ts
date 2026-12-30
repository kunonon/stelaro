import { expect, it } from "vitest"
import {
  NODE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import {
  apiSelectors,
  filterTable,
  formatLabel,
  parseQuery,
  queryHints,
  splitPrefix,
  unfinishedLabelKey,
  withNamedColumns,
  withOnlyNamespace,
  withTerm,
} from "@/domain/search-query"
import { distinctValues, suggest } from "@/domain/search-suggest"

const kindOf = (name: string): ResourceKind =>
  RESOURCE_KINDS.find(({ kind }) => kind === name) ?? POD_KIND

// [name, Restarts, Age, Node, labels, image]. Rows with null labels are rows of extension APIs that
// return no metadata.
type Line = [
  string,
  string,
  string,
  string,
  Record<string, string> | null,
  string?,
]
const pods = (lines: Line[]): ResourceTable => ({
  columns: ["Namespace", "Name", "Ready", "Restarts", "Age"],
  wideColumns: ["IP", "Node"],
  rows: lines.map(
    ([name, restarts, age, node, labels, image], at): ResourceRow => ({
      key: name,
      name,
      namespace: "shop",
      cells: ["shop", name, "0/1", restarts, age],
      wideCells: [`10.0.3.${at}`, node],
      object:
        labels === null
          ? {}
          : {
              metadata: { labels },
              spec: { containers: [{ name: "app", image }] },
            },
    }),
  ),
  truncated: false,
})

const PODS = pods([
  ["web-1", "5 (3d ago)", "12m", "worker-1", { app: "web" }, "nginx:1.25"],
  ["web-2", "0", "3h5m", "worker-10", { app: "Web" }, "nginx:1.26"],
  ["db-1", "12", "40d", "<none>", { tier: "", constructor: "x" }, "pg:17"],
  ["bare", "", "<invalid>", "worker-1", null],
])

const found = (text: string, table = PODS, kind: ResourceKind = POD_KIND) =>
  filterTable(
    table,
    kind,
    parseQuery(text, [
      ...table.columns,
      ...(table.wideColumns ?? []),
      "Images",
    ]),
  ).rows.map(({ name }) => name)

it("label: judges value match and key presence case-sensitively", () => {
  expect(found("label:app=web")).toEqual(["web-1"])
  expect(found("label:app=Web")).toEqual(["web-2"])
  expect(found("label=app=web")).toEqual(["web-1"])
  expect(found('label:"app=web"')).toEqual(["web-1"])
  expect(found("label:app")).toEqual(["web-1", "web-2"])
  expect(found("label:App")).toEqual([])
  // Object.prototype names, and labels with empty values.
  expect(found("label:toString")).toEqual([])
  expect(found("label:constructor=x")).toEqual(["db-1"])
  expect(found('label:tier=""')).toEqual(["db-1"])
  // Can be combined with OR and parentheses.
  expect(found("(label:app=web OR label:tier) restarts>5")).toEqual(["db-1"])
})

it("NOT label: also matches rows without the label, but not rows whose labels are undecidable", () => {
  expect(found("NOT label:app=web")).toEqual(["web-2", "db-1"])
  expect(found("-label:app")).toEqual(["db-1"])
  // Invalid forms do not match even with NOT.
  expect(found("label:app!=web")).toEqual([])
  expect(found("NOT label:app!=web")).toEqual([])
})

it("does not filter on unfinished label: and label:app=", () => {
  expect(parseQuery("label:")).toEqual({ type: "all" })
  expect(parseQuery("label:app=")).toEqual({ type: "all" })
  expect(unfinishedLabelKey("kind=Pod NOT label:ap")).toEqual({
    key: "ap",
    start: 13,
  })
  for (const text of ["label:ap ", "label:app=w", "label:ap web", "web"])
    expect(unfinishedLabelKey(text)).toBeNull()
})

it("filters by number and elapsed time comparisons such as restarts>5 and age<15m; restarts>=5 is not restarts=5", () => {
  expect(found("restarts>5")).toEqual(["db-1"])
  expect(found("restarts>=5")).toEqual(["web-1", "db-1"])
  expect(found("restarts<5")).toEqual(["web-2"])
  expect(found("restarts<=5")).toEqual(["web-1", "web-2"])
  expect(found("restarts=5")).toEqual([])
  // <invalid>, newer than the API server clock, is treated as the newest.
  expect(found("age<15m")).toEqual(["web-1", "bare"])
  expect(found("age>3h")).toEqual(["web-2", "db-1"])
  expect(found("age>=1d12h")).toEqual(["db-1"])
  // Does not filter before a value is typed.
  for (const text of ["restarts>", "restarts>=", "age<"])
    expect(parseQuery(text, PODS.columns)).toEqual({ type: "all" })
})

it("rows that cannot be read as a number or duration do not match even with NOT", () => {
  expect(found("NOT restarts>5")).toEqual(["web-1", "web-2"])
  expect(found("NOT age>1d")).toEqual(["web-1", "web-2", "bare"])
  // 0/1 is not a number.
  expect(found("ready>=0")).toEqual([])
  expect(found("NOT ready>0")).toEqual([])
})

it("the < in node=<none> is not a comparison, and > in non-field words is searched as text", () => {
  expect(found("node=<none>")).toEqual(["db-1"])
  expect(parseQuery("<none>")).toEqual({ type: "text", text: "<none>" })
  expect(parseQuery("a->b")).toEqual({ type: "text", text: "a->b" })
})

it("-o wide columns and images are searched only when named as fields", () => {
  expect(found("worker-1")).toEqual([])
  expect(found("node=worker-1")).toEqual(["web-1", "bare"])
  expect(found("node:worker-1")).toEqual(["web-1", "web-2", "bare"])
  expect(found("ip:10.0.3")).toHaveLength(4)
  expect(found("nginx")).toEqual([])
  expect(found("images:nginx:1.25")).toEqual(["web-1"])
  // Does not match kinds without the column, even with NOT.
  const nodes: ResourceTable = {
    columns: ["Name"],
    rows: [{ key: "n", name: "n", namespace: null, cells: ["n"] }],
    truncated: false,
  }
  expect(
    filterTable(nodes, NODE_KIND, parseQuery("NOT node=a", ["Node"])).rows,
  ).toEqual([])
})

it("during a search, shows only the named hidden columns, right after Name", () => {
  const available = [...PODS.columns, "Images", "IP", "Node"]
  const reveal = (text: string) =>
    withNamedColumns(parseQuery(text, available), available, [
      "Namespace",
      "Name",
      "Ready",
    ])
  expect(reveal("node=a OR (NOT ip:1 restarts>1)")).toEqual([
    "Namespace",
    "Name",
    "Restarts",
    "IP",
    "Node",
    "Ready",
  ])
  // Not shown for namespace and name written in the search box, non-field words or labels.
  expect(reveal("namespace=a name:b web label:node=x")).toEqual([
    "Namespace",
    "Name",
    "Ready",
  ])
})

it("passes to the API server only completed, whole-query labels and Pod node=", () => {
  const pod = (text: string) => apiSelectors(text, POD_KIND)
  expect(pod("kind=Pod label:app=web label:tier node=Worker-1 x")).toEqual({
    labelSelector: "app=web,tier",
    fieldSelector: "spec.nodeName=worker-1",
  })
  expect(pod('label:tier="" ')).toEqual({ labelSelector: "tier=" })
  expect(pod("(a OR b) AND label:example.com/app=web ")).toEqual({
    labelSelector: "example.com/app=web",
  })
  for (const text of [
    // Being typed.
    "label:app=w",
    "label:ap",
    "node=wor",
    // Does not apply to the whole.
    "label:app=web OR web",
    "kind=Pod label:app=web OR web",
    "NOT label:app=web ",
    "-label:app=web ",
    "(label:app=web) ",
    // Not an exact match, not in Node name form, not in label form.
    "node:worker ",
    "node=<none> ",
    "label:app!=web ",
    "label:a/b/c ",
    `label:${"a".repeat(64)} `,
    "web ",
  ])
    expect(pod(text), text).toBeNull()
  // spec.nodeName is rejected with 400 if sent to kinds other than Pod.
  expect(apiSelectors("node=a label:b ", kindOf("Deployment"))).toEqual({
    labelSelector: "b",
  })
})

it("reads unreadable comparisons as absent and returns a hint", () => {
  const columns = PODS.columns
  for (const word of ["restarts>abc", "age<15", "name>x"]) {
    expect(parseQuery(word, columns), word).toEqual({ type: "all" })
    expect(queryHints(word, columns)).toEqual([
      { type: "unreadable-comparison", word },
    ])
  }
  expect(queryHints("foo>5 a->b", columns)).toEqual([
    { type: "unknown-field", field: "foo", word: "foo>5" },
  ])
})

it("returns label form hints only after the term is complete", () => {
  expect(queryHints("label:example.com/")).toEqual([])
  expect(queryHints("label:app!=web ")).toEqual([
    { type: "invalid-label", label: "app!=web" },
  ])
  expect(queryHints("label:app=web ")).toEqual([])
})

it("an added term applies to the whole current condition by AND, without duplicating the same term", () => {
  const term = "status=Running"
  expect(withTerm("kind=Pod ", term)).toBe("kind=Pod status=Running ")
  expect(withTerm("kind=Pod status=Running web", term)).toBe(
    "kind=Pod web status=Running ",
  )
  expect(withTerm("kind=Pod a OR b", term)).toBe(
    "kind=Pod (a OR b) status=Running ",
  )
  // A half-typed NOT, unclosed parenthesis or quote does not swallow the added term.
  expect(withTerm("web NOT", term)).toBe("web status=Running ")
  expect(withTerm("(a OR b", term)).toBe("(a OR b) status=Running ")
  expect(withTerm('web "a b', term)).toBe('web "a b" status=Running ')
  expect(withTerm('kind=Pod a OR "b c', term)).toBe(
    'kind=Pod (a OR "b c") status=Running ',
  )
  expect(withTerm("kind=Pod a OR (b", term)).toBe(
    "kind=Pod (a OR (b)) status=Running ",
  )
  // An extra closing parenthesis does not close the added parenthesis.
  expect(parseQuery(withTerm("a) OR b", "ns=x"))).toEqual(
    parseQuery("(a OR b) ns=x"),
  )
  expect(withOnlyNamespace('web "a b', "x")).toBe('web "a b" namespace=x ')
})

it("separates a prefix of only kind and namespace", () => {
  expect(splitPrefix("kind=Pod namespace=shop 10.42.1.17 ")).toEqual({
    prefix: "kind=Pod namespace=shop ",
    rest: "10.42.1.17",
  })
  expect(splitPrefix("kind=Pod (namespace=a OR namespace=b) x y").rest).toBe(
    "x y",
  )
  expect(splitPrefix("fd00::1").rest).toBe("fd00::1")
  expect(splitPrefix("kind=Pod ")).toEqual({ prefix: "kind=Pod ", rest: "" })
  expect(splitPrefix("a OR b").rest).toBe("a OR b")
})

it("suggests label keys then values, quoting when inserting labels without values", () => {
  const source = {
    namespaces: [],
    kinds: [],
    columns: ["Node"],
    valuesOf: () => [],
    labelKeys: () => ["app", "tier"],
    labelValues: (key: string) => (key === "app" ? ["web", "api"] : [""]),
  }
  const at = (text: string) => suggest(text, text.length, source)
  expect(at("lab")[0].items[0].text).toBe("label:")
  expect(at("label:").map(({ heading, items }) => [heading, items])).toEqual([
    [
      { type: "label" },
      [
        { label: "app", text: "label:app=", cursor: 10 },
        { label: "tier", text: "label:tier=", cursor: 11 },
      ],
    ],
  ])
  const [values] = at("-label:app=w")
  expect(values.heading).toEqual({ type: "label-value", key: "app" })
  expect(values.items.map(({ text }) => text)).toEqual(["-label:app=web "])
  expect(at("label:tier=")[0].items[0].text).toBe('label:tier="" ')
  // A completed value is not suggested again; the next condition is shown.
  expect(at("label:app=web")[0].heading).toEqual({ type: "narrow" })
  // Comparison values have no completions.
  expect(at("node>")).toEqual([])
  expect(formatLabel({ key: "a", value: "" })).toBe('label:a=""')
})

it("suggests -o wide column values even when there are more than 30 kinds", () => {
  const many = pods(
    Array.from(
      { length: 40 },
      (_, at): Line => [`p-${at}`, String(at), "1m", `node-${at}`, {}],
    ),
  )
  expect(distinctValues([many], "Restarts")).toEqual([])
  expect(distinctValues([many], "Node")).toHaveLength(40)
})
