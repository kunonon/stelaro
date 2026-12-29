import { expect, it } from "vitest"
import {
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import {
  filterTable,
  kindNamed,
  parseQuery,
  scopedKind,
} from "@/domain/search-query"
import {
  distinctValues,
  type Suggestion,
  type SuggestionHeading,
  type SuggestSource,
  suggest,
} from "@/domain/search-suggest"

const PODS: ResourceTable = {
  columns: ["Namespace", "Name", "Status", "Age"],
  rows: [
    ["shop", "web-1", "Running", "5d"],
    ["shop", "db-1", "CrashLoopBackOff", "5d"],
    ["kube-system", "coredns", "Running", "9d"],
  ].map(([namespace, name, status, age]) => ({
    key: name,
    name,
    namespace,
    cells: [namespace, name, status, age],
  })),
  truncated: false,
}

// Separate from the real kind list, so adding kinds does not change the expected completions.
const kindOf = (label: string, kind: string, group = ""): ResourceKind => ({
  group,
  version: "v1",
  plural: label.toLowerCase(),
  kind,
  namespaced: true,
  label,
})

const SOURCE: SuggestSource = {
  namespaces: ["default", "kube-public", "kube-system", "shop"],
  kinds: [
    POD_KIND,
    kindOf("Deployments", "Deployment", "apps"),
    kindOf("StatefulSets", "StatefulSet", "apps"),
    kindOf("DaemonSets", "DaemonSet", "apps"),
    kindOf("ReplicaSets", "ReplicaSet", "apps"),
    kindOf("Services", "Service"),
    kindOf("Secrets", "Secret"),
    kindOf("Namespaces", "Namespace"),
  ],
  columns: PODS.columns,
  valuesOf: (column) => distinctValues([PODS], column),
}

// Heading and completion names. Fixed headings and fields return IDs, not UI names, so prefix # to
// tell them from value text. Column value headings are column names, and value and kind completions
// keep their text.
const headingOf = (heading: SuggestionHeading) =>
  heading.type === "column" ? heading.column : `#${heading.type}`
const nameOf = (label: Suggestion["label"]) =>
  typeof label === "string" ? label : `#${label.field}`

// Format completions as "heading: label, …" to make checking easy.
const labels = (text: string, cursor = text.length) =>
  suggest(text, cursor, SOURCE).map(
    (group) =>
      `${headingOf(group.heading)}: ${group.items.map((item) => nameOf(item.label)).join(", ")}`,
  )

const pick = (text: string, label: string, cursor = text.length) => {
  const found = suggest(text, cursor, SOURCE)
    .flatMap((group) => group.items)
    .find((item) => nameOf(item.label) === label)
  if (!found) throw new Error(`${label} is not suggested for "${text}"`)
  return found
}

it("with nothing typed shows fields to filter by; namespace and name columns and Age are not offered as fields", () => {
  expect(labels("")).toEqual([
    "#narrow: #namespace, #kind, #name, Status",
    "#combine: NOT",
  ])
  // If there are conditions already, also offer ways to combine.
  expect(labels("web ")).toEqual([
    "#narrow: #namespace, #kind, #name, Status",
    "#combine: OR, NOT, (",
  ])
})

it("choosing a field shows value completions, choosing a value inserts the condition, then the next field", () => {
  // Choose Namespace.
  const field = pick("", "#namespace")
  expect(field.text).toBe("namespace=")
  expect(labels(field.text, field.cursor)).toEqual([
    "#namespace: default, kube-public, kube-system, shop",
  ])

  // Choose a value.
  const value = pick(field.text, "shop", field.cursor)
  expect(value.text).toBe("namespace=shop ")
  expect(value.cursor).toBe(value.text.length)
  expect(labels(value.text, value.cursor)[0]).toBe(
    "#narrow: #namespace, #kind, #name, Status",
  )

  // Then choose Status and pick from the values in the table.
  const status = pick(value.text, "Status", value.cursor)
  expect(status.text).toBe("namespace=shop status=")
  expect(labels(status.text, status.cursor)).toEqual([
    "Status: CrashLoopBackOff, Running",
  ])
  const done = pick(status.text, "Running", status.cursor)
  expect(done.text).toBe("namespace=shop status=Running ")

  // The resulting query can be used to filter as is.
  const query = parseQuery(done.text, PODS.columns)
  expect(
    filterTable(PODS, POD_KIND, query).rows.map((row) => row.name),
  ).toEqual(["web-1"])
})

it("narrows value completions by what is being typed", () => {
  expect(labels("namespace=kube")).toEqual([
    "#namespace: kube-public, kube-system",
  ])
  expect(labels("ns:SYS")).toEqual(["#namespace: kube-system"])
  expect(labels("kind=set")).toEqual([
    "#kind: StatefulSets, DaemonSets, ReplicaSets",
  ])
  expect(pick("kind=set", "DaemonSets").text).toBe("kind=DaemonSet ")
  expect(labels("status:crash")).toEqual(["Status: CrashLoopBackOff"])
  // If no value applies, show nothing.
  expect(labels("namespace=zzz")).toEqual([])
  // name has no value completions. Unknown fields likewise.
  expect(labels("name:we")).toEqual([])
  expect(labels("nginx:1")).toEqual([])
})

it("in the middle of a word shows fields starting with it, and namespaces and kinds containing it", () => {
  // The Namespaces kind also contains na.
  expect(labels("na")).toEqual([
    "#narrow: #namespace, #name",
    "#kind: Namespaces",
  ])
  expect(labels("kube")).toEqual(["#namespace: kube-public, kube-system"])
  expect(labels("pod")).toEqual(["#kind: Pods"])
  expect(pick("kube", "kube-system").text).toBe("namespace=kube-system ")
  expect(labels("st")[0]).toBe("#narrow: Status")
})

it("replaces only the word at the cursor, keeping surrounding conditions and the NOT mark (-)", () => {
  // Fix a word in the middle.
  const text = "web ns:ku AND status=Running"
  const cursor = "web ns:ku".length
  expect(pick(text, "kube-system", cursor)).toEqual({
    label: "kube-system",
    text: "web namespace=kube-system AND status=Running",
    cursor: "web namespace=kube-system".length,
  })
  // Right after a parenthesis, and after -.
  expect(pick("(ns=", "shop").text).toBe("(namespace=shop ")
  expect(pick("web -kind=", "Pods").text).toBe("web -kind=Pod ")
  // Nothing inside quotes.
  expect(labels('name:"we')).toEqual([])
})

it("columns with too many values get no value completions", () => {
  expect(distinctValues([PODS], "Status")).toEqual([
    "CrashLoopBackOff",
    "Running",
  ])
  expect(distinctValues([PODS], "status", 1)).toEqual([])
  expect(distinctValues([PODS], "No such column")).toEqual([])
})

it("after a word completed with a value, suggests the next condition rather than the same value", () => {
  // Focusing the namespace=kube-system inserted by Show resources.
  expect(labels("namespace=kube-system")).toEqual([
    "#narrow: #namespace, #kind, #name, Status",
    "#combine: OR, NOT, (",
  ])
  // Choosing inserts it after a space.
  expect(pick("namespace=kube-system", "Status").text).toBe(
    "namespace=kube-system status=",
  )
  // While other values still apply, stay with value completions.
  expect(labels("namespace=kube")).toEqual([
    "#namespace: kube-public, kube-system",
  ])
})

it("shows all kinds, and returns the count not shown for numerous values", () => {
  const [kinds] = suggest("kind=", 5, SOURCE)
  expect(kinds.items).toHaveLength(SOURCE.kinds.length)
  expect(kinds.more).toBe(0)

  const many = {
    ...SOURCE,
    namespaces: Array.from({ length: 25 }, (_, at) => `team-${at}`),
  }
  const [namespaces] = suggest("namespace=", 10, many)
  expect(namespaces.items).toHaveLength(20)
  expect(namespaces.more).toBe(5)
})

it("a lower-case or offers first the completion turning it into the connective OR", () => {
  expect(labels("web or")[0]).toBe("#combine: OR")
  expect(pick("web or", "OR").text).toBe("web OR ")
  // Not offered if only contained in part of a word.
  expect(labels("web ord").join()).not.toContain("#combine")
})

it("with many fields, shows only the first ones", () => {
  const wide = {
    ...SOURCE,
    columns: Array.from({ length: 15 }, (_, at) => `Column ${at}`),
  }
  const [fields] = suggest("", 0, wide)
  // Namespace, Kind, Name and the first 9 columns.
  expect(fields.items).toHaveLength(12)
  expect(fields.more).toBe(6)
})

it("if a term already decides the kind, a kind completion rewrites it instead of adding", () => {
  // Choose Kind after the default kind=Pod, then choose a value.
  expect(pick("kind=Pod ", "#kind").text).toBe("kind=Pod kind=")
  expect(pick("kind=Pod kind=", "Deployments")).toMatchObject({
    text: "kind=Deployment ",
    cursor: "kind=Deployment ".length,
  })
  // Other conditions are kept. The same when choosing from the middle of a word.
  expect(pick("kind=Pod namespace=shop dep", "Deployments").text).toBe(
    "kind=Deployment namespace=shop ",
  )
  // If there is no term deciding the kind, insert at the typing position (so kind=a OR kind=b can
  // be built).
  expect(pick("kind=Pod OR kind=", "Services").text).toBe(
    "kind=Pod OR kind=Service ",
  )
  expect(pick("web -kind=", "Secrets").text).toBe("web -kind=Secret ")
})

it("choosing a field before a word does not join it to the following word", () => {
  expect(pick("kind=Pod ", "#namespace", 0)).toMatchObject({
    text: "namespace= kind=Pod ",
    cursor: "namespace=".length,
  })
})

it("rewriting a kind keeps single spaces when words follow, leaving the cursor where typing was", () => {
  expect(
    pick("kind=Pod dep web", "Deployments", "kind=Pod dep".length),
  ).toEqual({
    label: "Deployments",
    text: "kind=Deployment web",
    cursor: "kind=Deployment ".length,
  })
  // If the term to rewrite is after the typing position, put the cursor after it. Continued typing
  // does not break the kind specification.
  expect(pick("dep kind=Pod", "Deployments", 3)).toMatchObject({
    text: "kind=Deployment ",
    cursor: "kind=Deployment ".length,
  })
  const after = pick("web dep kind=Pod", "Deployments", "web dep".length)
  expect(after).toMatchObject({
    text: "web kind=Deployment ",
    cursor: "web kind=Deployment ".length,
  })
  const typed = `${after.text.slice(0, after.cursor)}x${after.text.slice(after.cursor)}`
  expect(scopedKind(typed)).toBe("deployment")
})

it("replaces the whole word even with a quoted value after the cursor, keeping quotes matched", () => {
  const picked = pick('status="Not Ready" kind=Pod', "Running", 7)
  expect(picked.text).toBe("status=Running kind=Pod")
  expect(scopedKind(picked.text)).toBe("pod")
  // An unclosed quote runs to the end.
  expect(pick('status="Not Ready', "Running", 7).text).toBe("status=Running ")
})

it("offers nothing inside quotes, whether after a space or mid-word", () => {
  expect(labels('name="a b')).toEqual([])
  expect(labels('name="a b"', 'name="a '.length)).toEqual([])
  // Shown after it closes.
  expect(labels('name="a b" ')[0]).toBe(
    "#narrow: #namespace, #kind, #name, Status",
  )
})

it("choosing mid-word replaces the rest of the word; before a word it keeps that word", () => {
  expect(pick("status=Running", "Running", "status=Run".length)).toMatchObject({
    text: "status=Running ",
    cursor: "status=Running ".length,
  })
  expect(pick("name", "#namespace", 2).text).toBe("namespace=")
  expect(pick("na web", "#namespace", 2)).toMatchObject({
    text: "namespace= web",
    cursor: "namespace=".length,
  })
  // Stop before a parenthesis.
  expect(pick("(ns=ku)", "kube-system", "(ns=ku".length).text).toBe(
    "(namespace=kube-system )",
  )
})

it("offers connectives only where there is something to connect to", () => {
  const combine = (text: string) =>
    labels(text).find((line) => line.startsWith("#combine"))
  expect(combine("web ")).toBe("#combine: OR, NOT, (")
  expect(combine("(a) ")).toBe("#combine: OR, NOT, (")
  // After operators and opening parentheses, do not suggest OR.
  expect(combine("web OR ")).toBe("#combine: NOT, (")
  expect(combine("web NOT ")).toBe("#combine: NOT, (")
  expect(combine("(")).toBe("#combine: NOT, (")
  // Not offered after -.
  expect(combine("web -")).toBeUndefined()
})

it("with a same-named kind in another group, writes the chosen kind's display name, which refers to it", () => {
  const middleware = kindOf(
    "Middleware (traefik.io)",
    "Middleware",
    "traefik.io",
  )
  const containous = kindOf(
    "Middleware (traefik.containo.us)",
    "Middleware",
    "traefik.containo.us",
  )
  const source = { ...SOURCE, kinds: [...SOURCE.kinds, middleware, containous] }
  const choose = (text: string, label: string) => {
    const found = suggest(text, text.length, source)
      .flatMap((group) => group.items)
      .find((item) => item.label === label)
    if (!found) throw new Error(`${label} is not suggested for "${text}"`)
    return found
  }

  // Choosing the second kind writes its display name in quotes, not kind=Middleware (which matches
  // the first).
  const picked = choose("kind=", "Middleware (traefik.containo.us)")
  expect(picked.text).toBe('kind="Middleware (traefik.containo.us)" ')
  expect(kindNamed(source.kinds, scopedKind(picked.text) ?? "")).toBe(
    containous,
  )
  // The same when rewriting a term that already decides the kind.
  const replaced = choose("kind=Pod midd", "Middleware (traefik.containo.us)")
  expect(replaced.text).toBe('kind="Middleware (traefik.containo.us)" ')
  // Kinds without a name clash are written by kind as before.
  expect(choose("kind=", "Deployments").text).toBe("kind=Deployment ")
})

it("choosing further namespace completions widens to match any of the chosen ones", () => {
  const first = pick("kind=Pod namespace=", "default")
  expect(first.text).toBe("kind=Pod namespace=default ")
  const typed = `${first.text}namespace=sh`
  const second = pick(typed, "shop")
  expect(second.text).toBe("kind=Pod (namespace=default OR namespace=shop) ")
  expect(second.cursor).toBe(second.text.length)
  const third = pick(`${second.text}public`, "kube-public")
  expect(third.text).toBe(
    "kind=Pod (namespace=default OR namespace=shop OR namespace=kube-public) ",
  )
  // For exclusions (-namespace=) and OR continuations, add as is.
  expect(pick("namespace=default -namespace=sh", "shop").text).toBe(
    "namespace=default -namespace=shop ",
  )
  expect(pick("namespace=default OR namespace=sh", "shop").text).toBe(
    "namespace=default OR namespace=shop ",
  )
})

it("offers deleting only when starting to type it and after =", () => {
  expect(labels("").join()).not.toContain("deleting")
  expect(labels("del")).toEqual(["#narrow: #deleting"])
  expect(labels("deleting=")).toEqual(["deleting: true, false"])
})
