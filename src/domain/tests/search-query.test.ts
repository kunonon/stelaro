import { expect, it } from "vitest"
import {
  kindsFromDiscovery,
  POD_KIND,
  RESOURCE_CATEGORIES,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import {
  addNamespace,
  columnsByPrevalence,
  exactNamespaces,
  fieldSelector,
  filterTable,
  formatTerm,
  kindNamed,
  logTerm,
  losesRowsWithMoreColumns,
  namesKind,
  parseQuery,
  qualifiedKind,
  queryAnnotations,
  queryHints,
  scopedKind,
  withKind,
  withOnlyNamespace,
  withoutExactNamespace,
  writtenKind,
} from "@/domain/search-query"

const kindOf = (label: string): ResourceKind => {
  const found = RESOURCE_CATEGORIES.flatMap((category) => category.kinds).find(
    (kind) => kind.label === label,
  )
  if (!found) throw new Error(label)
  return found
}

const row = (
  key: string,
  namespace: string | null,
  name: string,
  ...rest: string[]
) => ({
  key,
  name,
  namespace,
  cells: namespace === null ? [name, ...rest] : [namespace, name, ...rest],
})

const PODS: ResourceTable = {
  columns: ["Namespace", "Name", "Ready", "Status", "Restarts", "Image"],
  rows: [
    row("1", "shop", "web-1", "1/1", "Running", "0", "nginx:1.27"),
    row(
      "2",
      "Shop-Data",
      "db-1",
      "0/1",
      "CrashLoopBackOff",
      "1 (108m ago)",
      "postgres:17",
    ),
    row("3", "infra", "cache", "1/1", "Running", "0", "10.42.0.5:53"),
    row("4", "default", "web-2", "1/1", "Completed", "0", "nginx:1.27"),
    row("5", "default-2", "job-1", "0/1", "Pending", "0", "busybox"),
  ],
  truncated: true,
}

// Keys of rows matching the query.
const keys = (text: string, table = PODS, kind = POD_KIND) =>
  filterTable(table, kind, parseQuery(text, table.columns)).rows.map(
    (found) => found.key,
  )

it("keeps rows containing the string in any column, case-insensitively, as earlier search did", () => {
  expect(keys(" SHOP ")).toEqual(["1", "2"])
  expect(keys("web")).toEqual(["1", "4"])
  // An empty string does not filter and returns the given table as is. The truncation mark is kept
  // too.
  const all = parseQuery("  ", PODS.columns)
  expect(filterTable(PODS, POD_KIND, all)).toBe(PODS)
  expect(filterTable(PODS, POD_KIND, parseQuery("web")).truncated).toBe(true)
})

it("searches x:y and x=y of unknown fields as strings, not field specifications", () => {
  expect(keys("nginx:1.27")).toEqual(["1", "4"])
  expect(keys("10.42.0.5:53")).toEqual(["3"])
  expect(keys("kube-system")).toEqual([])
  expect(keys("shop-data")).toEqual(["2"])
  expect(parseQuery("app=web", PODS.columns)).toEqual({
    type: "text",
    text: "app=web",
  })
  // Columns not in the table are not treated as fields.
  expect(parseQuery("status:Running", ["Name"])).toEqual({
    type: "text",
    text: "status:running",
  })
})

it("filters by field; = is exact match, : is contains", () => {
  // default does not match default-2.
  expect(keys("namespace=default")).toEqual(["4"])
  expect(keys("namespace:default")).toEqual(["4", "5"])
  expect(keys("ns:shop")).toEqual(["1", "2"])
  expect(keys("NS=SHOP")).toEqual(["1"])
  expect(keys("name:web")).toEqual(["1", "4"])
  expect(keys("name=web")).toEqual([])
  // Table column names. Compared ignoring symbols and upper case.
  expect(keys("status:running")).toEqual(["1", "3"])
  expect(keys("Status=completed")).toEqual(["4"])
  expect(keys("ready=0/1")).toEqual(["2", "5"])
  const deployments: ResourceTable = {
    columns: ["Namespace", "Name", "Up-to-date"],
    rows: [row("a", "shop", "web", "2"), row("b", "shop", "api", "0")],
    truncated: false,
  }
  expect(keys("up-to-date=0", deployments, kindOf("Deployments"))).toEqual([
    "b",
  ])
})

it("kind accepts any of the kind's names (Pod, Pods, pods)", () => {
  for (const text of ["kind=pod", "kind=Pods", "kind:po", "KIND=PODS"]) {
    expect(keys(text)).toHaveLength(5)
  }
  expect(keys("kind=deployment")).toEqual([])
  expect(keys("kind:deploy", PODS, kindOf("Deployments"))).toHaveLength(5)
})

it("combines with AND, OR, NOT and parentheses; precedence is NOT, AND, OR", () => {
  expect(keys("shop AND db")).toEqual(["2"])
  // Just juxtaposed means AND.
  expect(keys("shop db")).toEqual(["2"])
  expect(keys("web OR cache")).toEqual(["1", "3", "4"])
  expect(keys("NOT status:Running")).toEqual(["2", "4", "5"])
  expect(keys("-status:Running")).toEqual(["2", "4", "5"])
  expect(keys("nginx AND NOT namespace=default")).toEqual(["1"])
  // AND binds first: cache OR (web AND default)
  expect(keys("cache OR web AND default")).toEqual(["3", "4"])
  expect(keys("(cache OR web) AND default")).toEqual(["4"])
  expect(keys("NOT (status:Running OR status:Completed)")).toEqual(["2", "5"])
  expect(keys("NOT NOT web")).toEqual(["1", "4"])
  // Lower-case and / or / not are plain strings.
  expect(keys("web or cache")).toEqual([])
})

it("quotes search for one word containing spaces or parentheses", () => {
  expect(keys('"1 (108m ago)"')).toEqual(["2"])
  expect(keys('restarts="1 (108m ago)"')).toEqual(["2"])
  expect(keys('"AND"')).toEqual([])
  // - outside quotes is NOT. - inside quotes is a character.
  expect(keys('-"1 (108m ago)"')).toEqual(["1", "3", "4", "5"])
  expect(keys('-restarts="1 (108m ago)"')).toEqual(["1", "3", "4", "5"])
  expect(parseQuery('"-web"')).toEqual({ type: "text", text: "-web" })
  // Even without quotes, parentheses are read as grouping, so the contained words find it.
  expect(keys("1 (108m ago)")).toEqual(["2"])
})

it("reads half-typed input as if that part were absent, without emptying the list", () => {
  const shop = keys("shop")
  for (const text of [
    "shop AND",
    "shop OR",
    "shop NOT",
    "shop AND NOT",
    "shop -",
    "shop (",
    "(shop",
    "shop )",
    "shop ns:",
    "shop status=",
    "shop NOT ns:",
    "shop OR (",
    'shop "',
    "AND shop",
    "OR shop",
    "shop AND AND",
    "shop NOT AND",
  ]) {
    expect(keys(text), text).toEqual(shop)
  }
  // Cutting at any length does not throw.
  const sample = 'ns=shop AND (kind:pod OR -"a b") NOT status:Run OR name="x'
  for (let length = 0; length <= sample.length; length += 1) {
    expect(() => keys(sample.slice(0, length))).not.toThrow()
  }
  expect(parseQuery("AND OR NOT ( ) -")).toEqual({ type: "all" })
})

it("fields a row lacks do not match even with NOT", () => {
  const configMaps: ResourceTable = {
    columns: ["Namespace", "Name", "Data"],
    rows: [row("c", "shop", "settings", "2")],
    truncated: false,
  }
  // In all-kinds search, the query read with fields is also applied to tables with other columns.
  const query = parseQuery("NOT status:Running", PODS.columns)
  expect(filterTable(configMaps, kindOf("ConfigMaps"), query).rows).toEqual([])

  const nodes: ResourceTable = {
    columns: ["Name"],
    rows: [row("n", null, "node-1")],
    truncated: false,
  }
  const outside = parseQuery("NOT namespace=kube-system")
  expect(filterTable(nodes, kindOf("Nodes"), outside).rows).toEqual([])
  expect(filterTable(PODS, POD_KIND, outside).rows).toHaveLength(5)
  // Matches if either side of the OR matches.
  const either = parseQuery("namespace=kube-system OR node")
  expect(filterTable(nodes, kindOf("Nodes"), either).rows).toHaveLength(1)
})

it("tells whether a kind is specified or restricted to some namespaces", () => {
  expect(namesKind(parseQuery("web"))).toBe(false)
  expect(namesKind(parseQuery("web AND (NOT kind=pod OR ns=a)"))).toBe(true)

  const names = (text: string) => exactNamespaces(parseQuery(text))
  expect(names("namespace=shop")).toEqual(["shop"])
  expect(names("web ns=shop kind=pod")).toEqual(["shop"])
  // OR combines only when every operand restricts the namespace. Sorted by name, duplicates
  // removed.
  expect(names("ns=shop OR ns=infra OR ns=shop")).toEqual(["infra", "shop"])
  expect(names("kind=Pod (ns=shop OR ns=infra) web")).toEqual(["infra", "shop"])
  expect(names("kind=Pod ns=shop OR ns=infra")).toEqual(["infra", "shop"])
  expect(names("ns=shop web OR ns=infra db")).toEqual(["infra", "shop"])
  expect(names("ns=shop OR web")).toBeNull()
  // AND is the overlap. With no overlap, no row can match, so read the one written first (not
  // everything).
  expect(names("(ns=a OR ns=b) (ns=b OR ns=c)")).toEqual(["b"])
  expect(names("ns=b ns=a")).toEqual(["b"])
  // contains (:) and inside NOT do not restrict.
  expect(names("namespace:shop")).toBeNull()
  expect(names("NOT ns=shop")).toBeNull()
  expect(names("NOT (ns=a OR ns=b)")).toBeNull()
})

it("formatting a term and re-reading it matches the same value", () => {
  expect(formatTerm("namespace", "default")).toBe("namespace=default")
  expect(keys(formatTerm("namespace", "default"))).toEqual(["4"])
  expect(formatTerm("restarts", "1 (108m ago)")).toBe('restarts="1 (108m ago)"')
  expect(keys(formatTerm("restarts", "1 (108m ago)"))).toEqual(["2"])
  expect(formatTerm("name", "")).toBe('name=""')
  // There is no way to escape quotes, so " is removed from values.
  expect(formatTerm("name", 'a"b')).toBe("name=ab")
})

it("a leading kind= applies to the whole condition; only when OR follows is normal precedence used", () => {
  // Read as kind=Pod (web OR db), not (kind=Pod AND web) OR db.
  expect(parseQuery("kind=Pod web OR db")).toEqual(
    parseQuery("kind=Pod (web OR db)"),
  )
  expect(parseQuery("kind=Pod AND web OR db")).toEqual(
    parseQuery("kind=Pod (web OR db)"),
  )
  expect(parseQuery("kind=Pod web db")).toEqual({
    type: "and",
    operands: [
      { type: "field", field: "kind", exact: true, value: "pod" },
      { type: "text", text: "web" },
      { type: "text", text: "db" },
    ],
  })
  // A kind= whose value is being typed is read as absent.
  expect(parseQuery("kind= web OR db")).toEqual(parseQuery("web OR db"))
  expect(parseQuery("kind=Pod OR kind=Service").type).toBe("or")
  // If not at the start, normal precedence.
  expect(parseQuery("web OR db kind=Pod").type).toBe("or")
})

it("scopedKind returns the kind= value when the query is restricted to one kind", () => {
  for (const [text, expected] of [
    ["kind=Pod", "pod"],
    ["kind=Pod ", "pod"],
    ['kind="Pod" web', "pod"],
    ["kind=Pod web OR db", "pod"],
    ["status=Running kind=Pod", "pod"],
    ["web AND kind=Deployment", "deployment"],
    // The value is being typed.
    ["kind=", ""],
    ["kind=Po web", "po"],
    // Not restricted to one kind.
    ["", null],
    ["web", null],
    ["namespace=shop", null],
    ["kind:pod", null],
    ["-kind=Pod", null],
    ["NOT kind=Pod", null],
    ["web NOT kind=Pod", null],
    ["(kind=Pod OR web)", null],
    ["web (kind=Pod)", null],
    ["kind=Pod OR kind=Service", null],
    ["web OR db kind=Pod", null],
    ['"kind=Pod"', null],
  ] as const) {
    expect(scopedKind(text), text).toBe(expected)
  }
})

it("kindNamed returns the kind a kind= value refers to, including Events", () => {
  expect(kindNamed(RESOURCE_KINDS, "pod")).toBe(POD_KIND)
  expect(kindNamed(RESOURCE_KINDS, "Pods")).toBe(POD_KIND)
  expect(kindNamed(RESOURCE_KINDS, "event")?.kind).toBe("Event")
  expect(kindNamed(RESOURCE_KINDS, "po-")).toBeNull()
  expect(kindNamed(RESOURCE_KINDS, "")).toBeNull()
})

it("kindNamed returns kinds by kubectl short names too (svc, cm, PVC)", () => {
  expect(kindNamed(RESOURCE_KINDS, "po")).toBe(POD_KIND)
  expect(kindNamed(RESOURCE_KINDS, "svc")?.kind).toBe("Service")
  expect(kindNamed(RESOURCE_KINDS, "cm")?.kind).toBe("ConfigMap")
  expect(kindNamed(RESOURCE_KINDS, "PVC")?.kind).toBe("PersistentVolumeClaim")
  expect(kindNamed(RESOURCE_KINDS, "pv")?.kind).toBe("PersistentVolume")
  // Kinds without short names (Secret, Job) are not matched by short names.
  expect(kindNamed(RESOURCE_KINDS, "sec")).toBeNull()
  // The same for kinds with discovery short names.
  const widget: ResourceKind = {
    group: "example.com",
    version: "v1",
    plural: "widgets",
    kind: "Widget",
    namespaced: true,
    label: "Widget",
    shortNames: ["wd"],
  }
  expect(kindNamed([...RESOURCE_KINDS, widget], "wd")).toBe(widget)
})

// A cluster with same-named kinds in other groups: the fixed Service and the Knative Service, and
// Middleware in two groups.
const SHARED_KINDS = kindsFromDiscovery(
  [
    {
      group: "",
      version: "v1",
      plural: "pods",
      kind: "Pod",
      namespaced: true,
      shortNames: ["po"],
    },
    {
      group: "",
      version: "v1",
      plural: "services",
      kind: "Service",
      namespaced: true,
      shortNames: ["svc"],
    },
    {
      group: "serving.knative.dev",
      version: "v1",
      plural: "services",
      kind: "Service",
      namespaced: true,
      shortNames: ["ksvc"],
    },
    {
      group: "traefik.io",
      version: "v1alpha1",
      plural: "middlewares",
      kind: "Middleware",
      namespaced: true,
      shortNames: [],
    },
    {
      group: "traefik.containo.us",
      version: "v1alpha1",
      plural: "middlewares",
      kind: "Middleware",
      namespaced: true,
      shortNames: [],
    },
  ],
  RESOURCE_KINDS,
)

it("writtenKind returns the display name only when another kind shares the kind name", () => {
  const [pods, services, knative, middleware] = SHARED_KINDS
  expect(writtenKind(SHARED_KINDS, pods)).toBe("Pod")
  expect(writtenKind(SHARED_KINDS, services)).toBe("Services")
  expect(writtenKind(SHARED_KINDS, knative)).toBe(
    "Service (serving.knative.dev)",
  )
  expect(writtenKind(SHARED_KINDS, middleware)).toBe("Middleware (traefik.io)")
  // If only one is in the list, it stays as kind.
  expect(writtenKind(RESOURCE_KINDS, services)).toBe("Service")
})

it("a kind= written for the chosen kind refers to it whatever kind is being viewed", () => {
  for (const current of SHARED_KINDS) {
    for (const chosen of SHARED_KINDS) {
      // As when chosen from completions or the left list, write the kind= term and then read.
      const text = withKind(
        `kind=${current.kind} web`,
        writtenKind(SHARED_KINDS, chosen),
      )
      const scope = scopedKind(text)
      expect(scope).not.toBeNull()
      expect(
        kindNamed([current, ...SHARED_KINDS], scope ?? ""),
        `chose ${chosen.label} from ${current.label}: ${text}`,
      ).toBe(chosen)
    }
  }
})

it("kindNamed returns the earlier in order (the viewed kind) for shared names, and that kind for a display name", () => {
  const [, services, knative, middleware, containous] = SHARED_KINDS
  // Kind name and plural stay with the side that lists the viewed kind first.
  expect(kindNamed([knative, ...SHARED_KINDS], "service")).toBe(knative)
  expect(kindNamed([containous, ...SHARED_KINDS], "Middleware")).toBe(
    containous,
  )
  // The display name points to that kind even if another kind is being viewed.
  expect(kindNamed([knative, ...SHARED_KINDS], "Services")).toBe(services)
  expect(
    kindNamed([containous, ...SHARED_KINDS], "middleware (traefik.io)"),
  ).toBe(middleware)
})

it("the kind term of all-kinds search also keeps rows by short name", () => {
  const services = kindOf("Services")
  const configMaps = kindOf("ConfigMaps")
  const table: ResourceTable = {
    columns: ["Name"],
    rows: [row("1", "shop", "web", "web")],
    truncated: false,
  }
  const query = parseQuery("kind=svc OR kind=cm")
  expect(filterTable(table, services, query).rows).toHaveLength(1)
  expect(filterTable(table, configMaps, query).rows).toHaveLength(1)
  expect(filterTable(table, POD_KIND, query).rows).toHaveLength(0)
})

it("withKind rewrites the term deciding the kind, or adds one at the start", () => {
  for (const [text, expected] of [
    ["kind=Pod ", "kind=Service "],
    ["kind=Pod web", "kind=Service web"],
    ["kind=Pod web OR db", "kind=Service web OR db"],
    ["status=Running kind=Pod web", "status=Running kind=Service web"],
    ["kind=Po web", "kind=Service web"],
    ["", "kind=Service "],
    ["namespace=shop", "kind=Service namespace=shop"],
    ["web OR db", "kind=Service web OR db"],
    // Queries that specify the kind in another form disagree with the chosen kind, so are
    // discarded.
    ["kind=Pod OR kind=Secret", "kind=Service "],
    ["(kind=Pod OR web)", "kind=Service "],
    ["kind:pod", "kind=Service "],
  ] as const) {
    const written = withKind(text, "Service")
    expect(written, text).toBe(expected)
    // After rewriting, it is always restricted to that kind.
    expect(scopedKind(written), text).toBe("service")
    expect(namesKind(parseQuery(written)), text).toBe(true)
  }
})

it("withKind without a deciding term removes only AND terms touching the kind, keeping others as written", () => {
  for (const [text, expected] of [
    ["-kind=Pod web", "kind=Service web"],
    ["kind:pod web", "kind=Service web"],
    ["NOT kind=Pod namespace=a", "kind=Service namespace=a"],
    ["(kind=Pod OR kind=Secret) web", "kind=Service web"],
    ['web AND -kind=Pod AND "a b"', 'kind=Service web "a b"'],
    // If the whole is one OR, it cannot be split into terms, so keep only the chosen kind.
    ["kind=Pod OR kind=Secret", "kind=Service "],
    ["web OR kind=Pod", "kind=Service "],
    // The field is name (split at the first =), so the kind is not touched.
    ['-name="kind=x" web', 'kind=Service -name="kind=x" web'],
  ] as const) {
    const written = withKind(text, "Service")
    expect(written, text).toBe(expected)
    expect(scopedKind(written), text).toBe("service")
  }
})

it("withKind with null removes only the term deciding the kind", () => {
  for (const [text, expected] of [
    ["kind=Pod ", ""],
    ["kind=Pod web", "web"],
    ["kind=Pod AND web", "web"],
    ["web AND kind=Pod", "web"],
    ["web AND kind=Pod AND db", "web AND db"],
    ["status=Running kind=Pod web", "status=Running web"],
    // A half-typed AND is dropped even if away from the removed term.
    ["kind=Pod web AND", "web"],
    ["web kind=Pod AND", "web"],
    ["AND kind=Pod web", "web"],
    ["web AND kind=Pod AND ", "web"],
    // Trailing space is kept; the user may be typing more.
    ["kind=Pod web ", "web "],
    ["web kind=Pod ", "web "],
    // Spaces and AND inside quotes are not rewritten.
    ['kind=Pod "x AND', '"x AND'],
    ['kind=Pod name="a  b"', 'name="a  b"'],
    ['name="a  b" kind=Pod', 'name="a  b"'],
    ['kind=Pod "AND  x"', '"AND  x"'],
    // If no term decides the kind, leave as is.
    ["namespace=shop", "namespace=shop"],
    ["kind=Pod OR kind=Secret", "kind=Pod OR kind=Secret"],
  ] as const) {
    const written = withKind(text, null)
    expect(written, text).toBe(expected)
    if (text !== expected) expect(scopedKind(written), text).toBeNull()
  }
})

it("fieldSelector returns one term the API server can filter by, as field=value", () => {
  expect(fieldSelector("metadata.namespace", "shop")).toBe(
    "metadata.namespace=shop",
  )
  expect(fieldSelector("metadata.name", "kube-system")).toBe(
    "metadata.name=kube-system",
  )
  expect(fieldSelector("involvedObject.uid", "uid-1")).toBe(
    "involvedObject.uid=uid-1",
  )
})

it("columnsByPrevalence orders columns found in more tables first, ties by first appearance", () => {
  const table = (...columns: string[]): ResourceTable => ({
    columns,
    rows: [],
    truncated: false,
  })
  expect(
    columnsByPrevalence([
      table("Name", "Ready"),
      table("Name", "Status", "Ready"),
      table("Status", "Name"),
    ]),
  ).toEqual(["Name", "Ready", "Status"])
  expect(columnsByPrevalence([])).toEqual([])
})

it("for lists of kinds without namespaces, removes only top-level namespace=x", () => {
  expect(withoutExactNamespace(parseQuery("namespace=shop"))).toEqual(
    parseQuery(""),
  )
  expect(withoutExactNamespace(parseQuery("kind=node ns=shop"))).toEqual(
    parseQuery("kind=node"),
  )
  expect(withoutExactNamespace(parseQuery("kind=node ns=shop web"))).toEqual(
    parseQuery("kind=node web"),
  )
  // Terms joining only namespaces are removed as a group.
  expect(withoutExactNamespace(parseQuery("ns=a OR ns=b"))).toEqual(
    parseQuery(""),
  )
  expect(
    withoutExactNamespace(parseQuery("kind=node (ns=a OR ns=b) web")),
  ).toEqual(parseQuery("kind=node web"))
  // contains (:), OR mixed with other conditions, and inside NOT are not touched.
  for (const text of ["namespace:shop", "ns=a OR web", "NOT ns=shop"]) {
    expect(withoutExactNamespace(parseQuery(text))).toEqual(parseQuery(text))
  }
})

it("adds another namespace to the one already set, matching either", () => {
  const add = (before: string, after = "") => {
    const added = addNamespace(before, after, "c")
    return (
      added &&
      `${added.text.slice(0, added.cursor)}|${added.text.slice(added.cursor)}`
    )
  }
  expect(add("kind=Pod namespace=a ")).toBe(
    "kind=Pod (namespace=a OR namespace=c) |",
  )
  expect(add("kind=Pod (namespace=a OR ns=b) web ")).toBe(
    "kind=Pod (namespace=a OR namespace=b OR namespace=c) |web ",
  )
  expect(add("kind=Pod ns=a OR ns=b ")).toBe(
    "kind=Pod (namespace=a OR namespace=b OR namespace=c) |",
  )
  expect(add("", "namespace=a web")).toBe("(namespace=a OR namespace=c) |web")
  // Already selected names are not added again.
  expect(add("namespace=c ")).toBe("namespace=c |")
  // If there is no term to add to, or inside an OR continuation or parentheses, write as is.
  for (const before of [
    "",
    "web ",
    "namespace:a ",
    "NOT namespace=a ",
    "namespace=a OR ",
    "web (namespace=a ",
    "namespace=a OR web ",
  ]) {
    expect(add(before)).toBeNull()
  }
})

it("rewrites the search range to one namespace, keeping other conditions", () => {
  const only = (text: string) => withOnlyNamespace(text, "team-a")
  expect(only("kind=Pod ")).toBe("kind=Pod namespace=team-a ")
  expect(only("")).toBe("namespace=team-a ")
  expect(only("kind=Pod (ns=a OR ns=b) web")).toBe(
    "kind=Pod web namespace=team-a ",
  )
  expect(only("kind=Pod ns=a OR ns=b")).toBe("kind=Pod namespace=team-a ")
  expect(only("ns=a OR ns=b")).toBe("namespace=team-a ")
  // Wrap an OR before adding; otherwise it applies only to the last term.
  expect(only("kind=Pod web OR db")).toBe(
    "kind=Pod (web OR db) namespace=team-a ",
  )
})

it("queryHints returns non-field x=y, non-upper-case connectives and unclosed quotes in written order", () => {
  const columns = ["Name", "Status"]
  expect(queryHints("kind=Pod stauts=Running", columns)).toEqual([
    { type: "unknown-field", field: "stauts", word: "stauts=Running" },
  ])
  // Terms with - and terms with quotes in values are also searched as strings, so give a hint.
  expect(queryHints('-stauts=Running x="a b"', columns)).toEqual([
    { type: "unknown-field", field: "stauts", word: "stauts=Running" },
    { type: "unknown-field", field: "x", word: "x=a b" },
  ])
  expect(queryHints("web or db", columns)).toEqual([
    { type: "lowercase-operator", word: "or" },
  ])
  // Mixed-case words are not upper case either. not is reported if a word follows.
  expect(queryHints("web And db", columns)).toEqual([
    { type: "lowercase-operator", word: "And" },
  ])
  expect(queryHints("not web", columns)).toEqual([
    { type: "lowercase-operator", word: "not" },
  ])
  expect(queryHints("(a) or (b)", columns)).toEqual([
    { type: "lowercase-operator", word: "or" },
  ])
  expect(queryHints('name="web', columns)).toEqual([{ type: "unclosed-quote" }])
  expect(queryHints('stauts=x web or db "a', columns)).toEqual([
    { type: "unknown-field", field: "stauts", word: "stauts=x" },
    { type: "lowercase-operator", word: "or" },
    { type: "unclosed-quote" },
  ])
})

it("queryHints returns nothing for x:y, an or inside quotes, known fields, a lone not or an or without neighbors", () => {
  const columns = ["Name", "Status"]
  for (const text of [
    // x:y of an unknown field is how to search as a string, like nginx:1.27.
    "nginx:1.27",
    "stauts:Running",
    'web "or" db',
    // Fields are the fixed ones (ns is namespace) and table column names. Case and symbols are not
    // distinguished.
    "kind=Pod ns=default name=web status=Running STATUS=x",
    "not",
    "web not",
    "or db",
    "web or",
    // An or with - was not meant as a connective.
    "web -or db",
    "web OR db AND NOT x",
    'name="a b"',
    // Unclosed parentheses and unmatched closing ones are harmless, so no hint.
    "(web OR db",
    "web)",
    "",
  ]) {
    expect(queryHints(text, columns), text).toEqual([])
  }
  // Without column names, fields made from columns are unknown fields.
  expect(queryHints("status=Running")).toEqual([
    { type: "unknown-field", field: "status", word: "status=Running" },
  ])
})

it("Object.prototype names as field names do not throw and are searched as strings as unknown fields", () => {
  for (const name of [
    "constructor",
    "toString",
    "__proto__",
    "valueOf",
    "hasOwnProperty",
  ]) {
    const text = `${name}=x`
    expect(parseQuery(text, []), text).toEqual({
      type: "text",
      text: text.toLowerCase(),
    })
    expect(scopedKind(text), text).toBeNull()
    expect(queryHints(text, []), text).toEqual([
      { type: "unknown-field", field: name, word: text },
    ])
  }
  // Aliases are read as before.
  expect(parseQuery("ns=default")).toEqual({
    type: "field",
    field: "namespace",
    exact: true,
    value: "default",
  })
})

const text = (value: string) => ({ type: "text", text: value })
const not = (value: string) => ({ type: "not", operand: text(value) })

it.each([
  // Not read as a field. A leading kind=x also does not apply to the conditions after it.
  ["kind=Pod", text("kind=pod")],
  ["name=foo", text("name=foo")],
  ["status:500", text("status:500")],
  [
    "kind=Pod a OR b",
    {
      type: "or",
      operands: [
        { type: "and", operands: [text("kind=pod"), text("a")] },
        text("b"),
      ],
    },
  ],
  // Quotes are removed only when they wrap the whole word once.
  ['"connection refused"', text("connection refused")],
  ['-"health check"', not("health check")],
  ['"-a"', text("-a")],
  ['"OR"', text("or")],
  ['-"foo(bar)"', not("foo(bar)")],
  ['""', { type: "all" }],
  // Other quotes are searched as characters.
  ['"level":"error"', text('"level":"error"')],
  ['-"level":"info"', not('"level":"info"')],
  ['msg="health check"', text('msg="health check"')],
  [':"error"', text(':"error"')],
  // When a space follows a colon after a closing quote, the space is included in the word.
  ['"level": "info"', text('"level": "info"')],
  ['-"level": "info"', not('"level": "info"')],
  ['-"code": 200', not('"code": 200')],
  [
    '"level": "error" OR timeout',
    { type: "or", operands: [text('"level": "error"'), text("timeout")] },
  ],
  [
    'timeout OR "level": "error"',
    { type: "or", operands: [text("timeout"), text('"level": "error"')] },
  ],
  [
    '{"level": "info", "msg": "a b"}',
    {
      type: "and",
      operands: [text('{"level": "info",'), text('"msg": "a b"}')],
    },
  ],
  // If a connective, parenthesis or end follows the colon, the space is not included.
  ['"level": OR a', { type: "or", operands: [text('"level":'), text("a")] }],
  ['"level": ORDER', text('"level": order')],
  ['"level": (a)', { type: "and", operands: [text('"level":'), text("a")] }],
  ['"level": ', text('"level":')],
  // \" inside quotes is not treated as a closing quote.
  ['-"msg":"say \\"hi there\\""', not('"msg":"say \\"hi there\\""')],
  [
    '"msg":"say \\"hi there\\"" OR b',
    { type: "or", operands: [text('"msg":"say \\"hi there\\""'), text("b")] },
  ],
  [
    '"path":"C:\\\\" a',
    { type: "and", operands: [text('"path":"c:\\\\"'), text("a")] },
  ],
  // \" outside quotes pairs with another \" (JSON put into a string).
  ['\\"level\\":\\"info\\"', text('\\"level\\":\\"info\\"')],
  [
    '-\\"level\\":\\"info\\" timeout',
    {
      type: "and",
      operands: [not('\\"level\\":\\"info\\"'), text("timeout")],
    },
  ],
  [
    '\\"level\\": \\"info\\" OR b',
    {
      type: "or",
      operands: [text('\\"level\\": \\"info\\"'), text("b")],
    },
  ],
  ['-\\"msg\\":\\"a (b)\\"', not('\\"msg\\":\\"a (b)\\"')],
  // An unmatched \" is a character and does not swallow following words. A quote after \\ opens.
  ['info\\" b', { type: "and", operands: [text('info\\"'), text("b")] }],
  ['a\\\\"b c"', text('a\\\\"b c"')],
  // A value ending with \.
  [
    'path="C:\\tmp\\" timeout',
    { type: "and", operands: [text('path="c:\\tmp\\"'), text("timeout")] },
  ],
  // An unclosed quote makes everything to the end one word. A leading quote is removed since it is
  // being typed.
  ['"connection ref', text("connection ref")],
  ['-"health ch', not("health ch")],
  ['msg="health ch', text('msg="health ch')],
  // Parentheses split words.
  ["-foo(bar)", { type: "and", operands: [not("foo"), text("bar")] }],
  ["-", { type: "all" }],
  // İ, whose length changes, is treated as i.
  ["\u0130stanbul", text("istanbul")],
])("reading for logs: %s", (query, expected) => {
  expect(parseQuery(query, "log")).toEqual(expected)
})

it("the log reading gives no field hints, and counts unclosed quotes by how words are read", () => {
  expect(queryHints("level=error foo=bar", "log")).toEqual([])
  expect(queryHints("a or b", "log")).toEqual([
    { type: "lowercase-operator", word: "or" },
  ])
  expect(queryHints('"msg":"say \\"hi\\""', "log")).toEqual([])
  for (const closed of [
    '-\\"level\\":\\"info\\" timeout',
    'info\\" b',
    '"path":"C:\\" b',
  ]) {
    expect(queryHints(closed, "log"), closed).toEqual([])
  }
  // The number of quotes is even, but the last opened quote is not closed.
  expect(queryHints('"msg":"say \\"hi', "log")).toEqual([
    { type: "unclosed-quote" },
  ])
  expect(queryHints('msg="health ch', "log")).toEqual([
    { type: "unclosed-quote" },
  ])
})

it("turns text selected in logs into a searchable form, or null if it cannot be written", () => {
  expect(logTerm("req-42")).toBe("req-42")
  expect(logTerm("level=error")).toBe("level=error")
  for (const text of ["handled request", "AND", "-1", "foo(bar)", "a: b"])
    expect(logTerm(text), text).toBe(`"${text}"`)
  expect(logTerm('say "hi" now')).toBeNull()
  expect(logTerm("")).toBeNull()
})

it("reads annotation:<key> as a field only while that column is shown", () => {
  const columns = ["annotation:x/Owner"]
  expect(parseQuery("annotation:x/Owner=Infra", columns)).toEqual({
    type: "field",
    field: "annotation:x/Owner",
    exact: true,
    value: "infra",
  })
  expect(parseQuery("annotation:x/Owner=Infra").type).not.toBe("field")
})

it("where the annotation column is hidden, says annotation:<key> is searched as text, except in logs", () => {
  const query = "kind=Deployment annotation:team=payments"
  const hint = { type: "hidden-annotation", key: "team" }
  expect(queryHints(query, ["Name"])).toEqual([hint])
  expect(queryHints("annotation:team", ["Name"])).toEqual([hint])
  const shown = ["Name", "annotation:team"]
  expect(queryHints(query, shown)).toEqual([])
  // Typing the key of a displayed column.
  expect(queryHints("annotation:te", shown)).toEqual([])
  expect(queryHints(query, "log")).toEqual([])
  expect(queryAnnotations(query, shown)).toEqual(["team"])
  expect(queryAnnotations(query, ["Name"])).toEqual([])
})

it("deleting filters by true or false whether deleting, and NOT does not pick rows without the field", () => {
  const table: ResourceTable = {
    columns: ["Name"],
    rows: [
      {
        ...row("going", null, "going"),
        object: { metadata: { deletionTimestamp: "2026-01-01T00:00:00Z" } },
      },
      { ...row("staying", null, "staying"), object: { metadata: {} } },
      row("unknown", null, "unknown"),
    ],
    truncated: false,
  }
  expect(keys("deleting=true", table)).toEqual(["going"])
  expect(keys("deleting=false", table)).toEqual(["staying"])
  expect(keys("NOT deleting=true", table)).toEqual(["staying"])
  // Half-typed input does not filter.
  expect(keys("deleting:", table)).toEqual(["going", "staying", "unknown"])
})

it("a plural with group in kind= does not match another kind of the same name", () => {
  const cluster = (group: string): ResourceKind => ({
    group,
    version: "v1",
    plural: "clusters",
    kind: "Cluster",
    namespaced: true,
    label: "Clusters",
    shortNames: [],
  })
  const capi = cluster("cluster.x-k8s.io")
  const cnpg = cluster("postgresql.cnpg.io")
  const name = qualifiedKind(capi)
  expect(name).toBe("clusters.cluster.x-k8s.io")
  expect(kindNamed([cnpg, capi], name)).toBe(capi)
  expect(kindNamed([cnpg], name)).toBeNull()
  const row = { key: "a", name: "a", namespace: "shop", cells: ["a"] }
  const table = { columns: ["Name"], truncated: false, rows: [row] }
  const query = parseQuery(`kind=${name} `)
  expect(filterTable(table, capi, query).rows).toEqual([row])
  expect(filterTable(table, cnpg, query).rows).toEqual([])
})

it("rows drop out as known columns grow only when non-field words are combined with NOT", () => {
  const loses = (text: string) => losesRowsWithMoreColumns(text, ["Name"])
  expect(loses("NOT status:Running")).toBe(true)
  expect(loses("web -restarts>5")).toBe(true)
  expect(loses("NOT (web OR status=Failed)")).toBe(true)
  expect(loses("status:Running")).toBe(false)
  expect(loses("nginx:1.27 web")).toBe(false)
  expect(loses("NOT name:web")).toBe(false)
  expect(loses("NOT label:app=web")).toBe(false)
  expect(losesRowsWithMoreColumns("NOT status:Running", ["Status"])).toBe(false)
})
