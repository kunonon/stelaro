import { describe, expect, it } from "vitest"
import { LAST_APPLIED, parseManifest, toYaml } from "@/domain/manifest"
import {
  anchorNote,
  compareThree,
  groupItems,
  isOnlyController,
  mergeText,
} from "@/domain/three-way"

const parse = (text: string) => parseManifest(text).value

// Lists changed fields as "side location".
const sides = (...versions: [unknown, unknown, unknown]) =>
  compareThree(...versions).map(({ side, label }) => `${side} ${label}`)

const deployment = (
  spec: Record<string, unknown>,
  metadata: Record<string, unknown> = {},
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "web",
    namespace: "shop",
    resourceVersion: "7",
    ...metadata,
  },
  spec,
})
const containers = (...items: Record<string, unknown>[]) =>
  deployment({ template: { spec: { containers: items } } })
const env = (...items: Record<string, unknown>[]) =>
  containers({ name: "web", env: items })
const LABEL = "spec.template.spec.containers[web]"

// The value of the body with the other side's fields merged, re-read.
const merged = (
  base: unknown,
  mine: unknown,
  theirs: unknown,
  taken: string[] = [],
  secret = false,
) => {
  const items = compareThree(base, mine, theirs, { secret })
  const keys = items.filter(({ label }) => taken.includes(label))
  const result = mergeText({
    text: toYaml(mine),
    base,
    theirs,
    taken: new Set(keys.map(({ key }) => key)),
    secret,
  })
  if ("error" in result) throw new Error(result.error)
  return parse(result.text)
}

describe("comparing three versions", () => {
  it("separates changes by one side, by both, and changes to the same value", () => {
    const base = deployment({ a: 1, b: 1, c: 1, d: 1 })
    const mine = deployment({ a: 2, b: 1, c: 2, d: 2 })
    const theirs = deployment({ a: 1, b: 2, c: 3, d: 2 })
    expect(sides(base, mine, theirs)).toEqual([
      "mine spec.a",
      "theirs spec.b",
      "both spec.c",
    ])
    expect(merged(base, mine, theirs)).toEqual(
      deployment({ a: 2, b: 2, c: 2, d: 2 }),
    )
    expect(merged(base, mine, theirs, ["spec.c"])).toEqual(
      deployment({ a: 2, b: 2, c: 3, d: 2 }),
    )
  })

  it("if one side removed and the other changed inside, conflicts at the removed level", () => {
    const probe = (port: number) => ({ httpGet: { port, path: "/" } })
    const of = (livenessProbe?: unknown) =>
      containers({ name: "web", ...(livenessProbe ? { livenessProbe } : {}) })
    const label = `both ${LABEL}.livenessProbe`
    expect(sides(of(probe(80)), of(), of(probe(81)))).toEqual([label])
    expect(sides(of(probe(80)), of(probe(81)), of())).toEqual([label])
    expect(
      merged(of(probe(80)), of(probe(81)), of(), [`${LABEL}.livenessProbe`]),
    ).toEqual(of())
  })

  it("when both sides create a map, keeps both key by key only if the user chooses the keys", () => {
    const base = containers({ name: "web" })
    const probe = (kind: string) =>
      containers({ name: "web", livenessProbe: { [kind]: { port: 80 } } })
    expect(sides(base, probe("httpGet"), probe("tcpSocket"))).toEqual([
      `both ${LABEL}.livenessProbe`,
    ])

    const labelled = (labels?: Record<string, string>) =>
      deployment({}, labels ? { labels } : {})
    expect(
      merged(labelled(), labelled({ mine: "1" }), labelled({ theirs: "1" })),
    ).toEqual(labelled({ mine: "1", theirs: "1" }))
    // If the other side removed the last label and the whole group vanished, it does not conflict
    // with an added label.
    expect(
      sides(labelled({ a: "1" }), labelled({ a: "1", b: "1" }), labelled()),
    ).toEqual(["theirs metadata.labels.a", "mine metadata.labels.b"])
  })

  it("if both switched to different mutually exclusive settings, conflicts over the whole group", () => {
    const of = (livenessProbe: Record<string, unknown>) =>
      containers({ name: "web", livenessProbe })
    const label = `${LABEL}.livenessProbe`
    const http = (port: number) => ({ httpGet: { port } })
    const tcp = { tcpSocket: { port: 1 } }
    const exec = { exec: { command: ["ls"] } }
    expect(sides(of(http(80)), of(tcp), of(exec))).toEqual([`both ${label}`])
    // Even when one side switched and the other changed within the original setting, whichever is
    // chosen only one setting remains.
    const versions = [of(http(80)), of(tcp), of(http(81))] as const
    expect(sides(...versions)).toEqual([`both ${label}`])
    expect(merged(...versions)).toEqual(of(tcp))
    expect(merged(...versions, [label])).toEqual(of(http(81)))

    // If only one side switched, or both changed within the same setting, merge per field.
    expect(
      merged(
        of({ ...http(80), periodSeconds: 1 }),
        of({ ...tcp, periodSeconds: 1 }),
        of({ ...http(80), periodSeconds: 2 }),
      ),
    ).toEqual(of({ ...tcp, periodSeconds: 2 }))
    expect(sides(of(http(80)), of(http(81)), of(http(82)))).toEqual([
      `both ${label}.httpGet.port`,
    ])
  })

  it.each([
    [
      "spec",
      deployment({ selector: 1 }),
      deployment({ selector: 1, minAvailable: 1 }),
      deployment({ selector: 1, maxUnavailable: 1 }),
    ],
    [
      "spec.strategy",
      deployment({ strategy: { type: "R", rollingUpdate: { maxSurge: 1 } } }),
      deployment({ strategy: { type: "Recreate" } }),
      deployment({ strategy: { type: "R", rollingUpdate: { maxSurge: 2 } } }),
    ],
    [
      "spec.defaultBackend",
      deployment({ defaultBackend: {} }),
      deployment({ defaultBackend: { service: { name: "a" } } }),
      deployment({ defaultBackend: { resource: { name: "a" } } }),
    ],
  ])(
    "mutually exclusive fields inside %s also conflict as a whole",
    (label, ...versions) => {
      expect(sides(...versions)).toEqual([`both ${label}`])
    },
  )

  it("does not split env and volumes elements into fields", () => {
    const base = env({ name: "A", value: "1" })
    const mine = env({ name: "A", value: "2" })
    const theirs = env({ name: "A", valueFrom: { fieldRef: {} } })
    expect(sides(base, mine, theirs)).toEqual([`both ${LABEL}.env[A]`])
    expect(merged(base, mine, theirs, [`${LABEL}.env[A]`])).toEqual(theirs)
  })

  it("keeps elements both added, placing them after the element preceding on the adding side", () => {
    const base = env({ name: "A" }, { name: "Z" })
    const mine = env({ name: "A" }, { name: "MINE" }, { name: "Z" })
    const theirs = env(
      { name: "A" },
      { name: "T1" },
      { name: "T2" },
      { name: "Z" },
      { name: "END" },
    )
    const items = compareThree(base, mine, theirs)
    expect(items.map(({ label, order }) => [label, order])).toEqual([
      [`${LABEL}.env[T1]`, true],
      [`${LABEL}.env[T2]`, true],
      [`${LABEL}.env[END]`, false],
      [`${LABEL}.env[MINE]`, true],
    ])
    // At the same place, the other side goes first.
    expect(merged(base, mine, theirs)).toEqual(
      env(
        { name: "A" },
        { name: "T1" },
        { name: "T2" },
        { name: "MINE" },
        { name: "Z" },
        { name: "END" },
      ),
    )
  })

  it("keeps both even when both add a list absent from the base", () => {
    const base = containers({ name: "web" })
    const mine = env({ name: "MINE" })
    const theirs = env({ name: "T" })
    expect(merged(base, mine, theirs)).toEqual(
      env({ name: "T" }, { name: "MINE" }),
    )
  })

  it("conflicts if elements of the same name were added with different contents", () => {
    expect(
      sides(
        containers({ name: "web" }),
        containers({ name: "web" }, { name: "side", image: "a" }),
        containers({ name: "web" }, { name: "side", image: "b" }),
      ),
    ).toEqual(["both spec.template.spec.containers[side]"])
  })

  it("if a reordered list was also changed by the other side, chooses it whole, listing vanishing elements", () => {
    const base = env({ name: "A" }, { name: "B" })
    const mine = env({ name: "B" }, { name: "A" }, { name: "LOG_COLOR" })
    const theirs = env({ name: "A" }, { name: "B" }, { name: "LOG_FORMAT" })
    const [item, ...rest] = compareThree(base, mine, theirs)
    expect(rest).toEqual([])
    expect(item).toMatchObject({
      side: "both",
      label: `${LABEL}.env`,
      removes: { mine: ["LOG_FORMAT"], theirs: ["LOG_COLOR"] },
    })
    expect(merged(base, mine, theirs, [`${LABEL}.env`])).toEqual(theirs)
    // If only the other side changed the order, no conflict.
    expect(merged(base, base, mine)).toEqual(mine)
  })

  it("lists that cannot be matched by name are one item as a whole", () => {
    const of = (...args: string[]) => containers({ name: "web", args })
    expect(sides(of("a"), of("a", "b"), of("c"))).toEqual([
      `both ${LABEL}.args`,
    ])
    const ports = (...values: number[]) =>
      deployment({ ports: values.map((port) => ({ port })) })
    expect(sides(ports(1), ports(1), ports(2))).toEqual(["theirs spec.ports"])
    // Even if only one version lacks name, do not match by index.
    expect(
      sides(
        deployment({ list: [{ name: "a" }] }),
        deployment({ list: [{ name: "a", x: 1 }] }),
        deployment({ list: [{ name: "a" }, { name: "a" }] }),
      ),
    ).toEqual(["both spec.list"])
  })
})

describe("status and controller fields", () => {
  const REVISION = "deployment.kubernetes.io/revision"
  const of = (version: string, revision: string, status: unknown) => ({
    ...deployment(
      { replicas: 1 },
      {
        resourceVersion: version,
        generation: Number(version),
        annotations: { [REVISION]: revision },
      },
    ),
    status,
  })

  it("takes in changes only the other side made without listing them, updating the version too", () => {
    const base = of("7", "1", { ready: 1 })
    const mine = { ...base, spec: { replicas: 5 } }
    const theirs = of("8", "2", { ready: 2 })
    const items = compareThree(base, mine, theirs)
    const groups = groupItems(items)
    expect(groups.theirs).toEqual([])
    expect(groups.unlisted).toBe(true)
    expect(groups.mine.map(({ label }) => label)).toEqual(["spec.replicas"])
    expect(isOnlyController(items)).toBe(true)
    expect(merged(base, mine, theirs)).toEqual({
      ...theirs,
      spec: { replicas: 5 },
    })
  })

  it("keeps your edits and conflicts if the other side changed too (status is also written for CRDs without the status subresource)", () => {
    const base = of("7", "1", { phase: "New", seen: 1 })
    const mine = {
      ...of("7", "1", { phase: "Done", seen: 1 }),
      spec: { replicas: 1 },
    }
    const quiet = of("8", "1", { phase: "New", seen: 2 })
    expect(isOnlyController(compareThree(base, mine, quiet))).toBe(false)
    expect(merged(base, mine, quiet)).toMatchObject({
      status: { phase: "Done", seen: 2 },
    })

    const theirs = of("8", "1", { phase: "Failed", seen: 1 })
    expect(groupItems(compareThree(base, mine, theirs)).both).toMatchObject([
      { label: "status.phase", mine: "Done", theirs: "Failed" },
    ])
    expect(merged(base, mine, theirs)).toMatchObject({
      status: { phase: "Done" },
    })
  })

  it("does not add back a removed resourceVersion line; lists deletion first and annotations last", () => {
    const base = deployment({ replicas: 1 })
    const { resourceVersion: _, ...metadata } = base.metadata
    const mine = { ...base, metadata }
    const theirs = deployment(
      { replicas: 2 },
      {
        annotations: { note: "x" },
        deletionTimestamp: "2026-12-23T00:00:00Z",
        resourceVersion: "8",
      },
    )
    const items = compareThree(base, mine, theirs)
    expect(groupItems(items).theirs.map(({ label }) => label)).toEqual([
      "metadata.deletionTimestamp",
      "spec.replicas",
      "metadata.annotations.note",
    ])
    expect(isOnlyController(items)).toBe(false)
    const result = merged(base, mine, theirs) as typeof base
    expect(result.metadata.resourceVersion).toBeUndefined()
  })
})

describe("Secret", () => {
  const secret = (more: Record<string, unknown>, version = "7") => ({
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "db", resourceVersion: version },
    ...more,
  })

  it("compares the same stringData and data key as one item, removing the stringData key if theirs is chosen", () => {
    const base = secret({ data: { password: "b2xk", user: "YQ==" } })
    const mine = { ...base, stringData: { password: "mine", extra: "x" } }
    const theirs = secret({ data: { password: "bmV3", user: "YQ==" } }, "8")
    const items = compareThree(base, mine, theirs, { secret: true })
    expect(groupItems(items).both).toMatchObject([
      {
        label: "data.password",
        base: "b2xk",
        mine: "bWluZQ==",
        theirs: "bmV3",
      },
    ])
    expect(merged(base, mine, theirs, ["data.password"], true)).toEqual({
      ...theirs,
      stringData: { extra: "x" },
    })
    // Choosing your own keeps stringData as is.
    expect(merged(base, mine, theirs, [], true)).toMatchObject({
      stringData: { password: "mine", extra: "x" },
    })
  })
})

describe("writing back into the body", () => {
  it("keeps comments and long values, writing strings that need quotes as strings", () => {
    const long = "x ".repeat(80).trim()
    const text = [
      "# top",
      "apiVersion: v1",
      "kind: ConfigMap",
      "metadata:",
      "  name: a # name",
      "data:",
      "  # mine",
      "  color: blue",
      `  long: ${long}`,
      "  flag: old",
      "",
    ].join("\n")
    const of = (data: Record<string, string>) => ({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: { name: "a" },
      data: { long, ...data },
    })
    const result = mergeText({
      text,
      base: of({ color: "red", flag: "old" }),
      theirs: of({ color: "red", flag: "yes", mode: "0644" }),
      taken: new Set(),
    })
    expect(result).toEqual({
      text: text.replace("flag: old", 'flag: "yes"').concat('  mode: "0644"\n'),
    })
  })

  it("can add to valueless maps and {}; the same value in two places does not become an alias", () => {
    const shared = { app: "web" }
    const base = { metadata: { name: "a" }, spec: {} }
    const theirs = {
      metadata: { name: "a", labels: shared },
      spec: { one: shared, two: shared },
    }
    const result = mergeText({
      text: "metadata:\n  name: a\n  labels:\nspec: {}\n",
      base,
      theirs,
      taken: new Set(),
    })
    expect(result).toEqual({
      text: "metadata:\n  name: a\n  labels:\n    app: web\nspec:\n  one:\n    app: web\n  two:\n    app: web\n",
    })
  })

  it("does not write back bodies with anchors or aliases, or unreadable bodies", () => {
    const text = "metadata: &m\n  name: a\nspec: *m\n"
    expect(anchorNote(text)).toContain("YAML anchors")
    expect(anchorNote("metadata:\n  name: '&a'\n")).toBe("")
    const versions = { base: {}, theirs: { x: 1 }, taken: new Set<string>() }
    expect(mergeText({ text, ...versions })).toEqual({
      error: anchorNote(text),
    })
    expect(mergeText({ text: "a: [b\n", ...versions })).toEqual({
      error: "Fix the errors in the manifest first",
    })
  })

  it("returns no body if the written result does not match on re-comparison", () => {
    // In a body with the same key's field in two places (inserted with `<<`), it remains even after
    // removal.
    const text = "metadata:\n  name: a\nspec:\n  <<: { gone: 1 }\n  kept: 1\n"
    const base = { metadata: { name: "a" }, spec: { gone: 1, kept: 1 } }
    const theirs = { metadata: { name: "a" }, spec: { kept: 1 } }
    expect(mergeText({ text, base, theirs, taken: new Set() })).toEqual({
      error: "These versions could not be merged automatically.",
    })
  })
})

it("identifies the applied body annotation (last-applied-configuration) field", () => {
  const of = (value: string) =>
    deployment({}, { annotations: { [LAST_APPLIED]: value } })
  const [item] = compareThree(of("1"), of("1"), of("2"))
  expect(item.path).toEqual(["metadata", "annotations", LAST_APPLIED])
})
