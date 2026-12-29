import { expect, it } from "vitest"
import {
  expands,
  FLUX_SOURCE_GROUP,
  type FluxNode,
  fluxChain,
  fluxKey,
  upstreamOf,
} from "@/domain/flux-chain"
import type { Check } from "@/domain/references"
import type { RelatedRef } from "@/domain/resource"

const GROUPS: Record<string, string> = {
  Kustomization: "kustomize.toolkit.fluxcd.io",
  HelmRelease: "helm.toolkit.fluxcd.io",
}
const refOf = (kind: string, name: string): RelatedRef => ({
  group: GROUPS[kind] ?? FLUX_SOURCE_GROUP,
  kind,
  namespace: "flux",
  name,
})

// Like the controller, status.observedGeneration is set to the current generation only when ready,
// unless specified.
interface Options {
  status?: "True" | "False" | "Unknown"
  reason?: string
  generation?: number
  observed?: number
  seen?: number
  helmChart?: string
}
const made = (
  spec: object,
  {
    status = "True",
    reason = "",
    generation = 2,
    observed = status === "True" ? generation : -1,
    seen = generation,
    helmChart,
  }: Options = {},
) => ({
  metadata: { generation },
  spec,
  status: {
    observedGeneration: observed,
    helmChart,
    conditions: [
      { type: "Ready", status, reason, observedGeneration: seen, message: "m" },
    ],
  },
})
const failing = (reason: string): Options => ({ status: "False", reason })
const git = { sourceRef: { kind: "GitRepository", name: "repo" } }
const after = (...names: string[]) => ({
  dependsOn: names.map((name) => ({ name })),
})

const chain = (
  root: unknown,
  others: Record<string, unknown> = {},
  rootKind = "Kustomization",
) => {
  const checks = new Map<string, Check>(
    Object.entries(others).map(([name, object]): [string, Check] => {
      const [kind, id] = name.split("/")
      return [
        fluxKey(refOf(kind, id)),
        object === null
          ? { state: "missing" }
          : typeof object === "string"
            ? { state: "unknown", reason: object }
            : { state: "found", object },
      ]
    }),
  )
  return fluxChain(root, refOf(rootKind, "root"), checks)
}
// Turns the tree into a list of "name: state mark".
const lines = (node: FluxNode): string[] => [
  `${node.ref.name}: ${node.state}${node.blocked ? " !" : ""}`,
  ...node.children.flatMap(lines).map((line) => `  ${line}`),
]

it("marks all of them when there are multiple sources of failure", () => {
  const found = chain(
    made(
      { ...git, ...after("db", "auth", "ok") },
      failing("DependencyNotReady"),
    ),
    {
      "GitRepository/repo": made({}),
      "Kustomization/db": made(git, failing("BuildFailed")),
      "Kustomization/auth": made(after("ldap"), failing("DependencyNotReady")),
      "Kustomization/ldap": made({}, failing("HealthCheckFailed")),
      "Kustomization/ok": made(after("never-read")),
    },
  )
  expect(lines(found)).toEqual([
    "root: waiting",
    "  repo: ready",
    "  db: failed !",
    "    repo: ready",
    "  auth: waiting",
    "    ldap: failed !",
    "  ok: ready",
  ])
})

it("indicates that upstream is omitted for an object that appears a second time", () => {
  const found = chain(made(after("a", "b"), failing("DependencyNotReady")), {
    "Kustomization/a": made(after("c"), failing("DependencyNotReady")),
    "Kustomization/b": made(after("a", "c"), failing("DependencyNotReady")),
    "Kustomization/c": made({}, failing("BuildFailed")),
  })
  const [first, second] = found.children
  expect([first.repeated, first.children.length]).toEqual([false, 1])
  expect(
    second.children.map(({ ref, state, repeated, children }) => [
      ref.name,
      state,
      repeated,
      children.length,
    ]),
  ).toEqual([
    ["a", "waiting", true, 0],
    // If no upstream was omitted, no mark is added.
    ["c", "failed", false, 0],
  ])
})

it("tells by the Condition generation, since status.observedGeneration stays old while failing", () => {
  const state = (options: Options) => {
    const { state, blocked } = chain(made({}, options))
    return [state, blocked]
  }
  // Failing since right after creation.
  expect(state({ ...failing("BuildFailed"), observed: -1 })).toEqual([
    "failed",
    true,
  ])
  // Also failing after spec was fixed.
  expect(
    state({ ...failing("BuildFailed"), generation: 5, observed: 3, seen: 5 }),
  ).toEqual(["failed", true])
  expect(state({ ...failing("DependencyNotReady"), observed: -1 })).toEqual([
    "waiting",
    false,
  ])
  // The fixed content has not been looked at yet.
  expect(state({ ...failing("BuildFailed"), generation: 5, seen: 4 })).toEqual([
    "progressing",
    false,
  ])
  expect(state({ generation: 5, observed: 4 })).toEqual(["progressing", false])
  expect(state({ status: "Unknown", reason: "Progressing" })).toEqual([
    "progressing",
    false,
  ])
  // A Condition without a generation is taken as the result of looking at the current content.
  const bare = made({}, failing("BuildFailed"))
  const { observedGeneration: _, ...condition } = bare.status.conditions[0]
  expect(chain({ ...bare, status: { conditions: [condition] } }).state).toBe(
    "failed",
  )
  expect(chain({ metadata: { generation: 1 }, spec: {} }).state).toBe(
    "progressing",
  )
})

it("treats an object waiting on a dependency as waiting even while the dependency is still applying", () => {
  const found = chain(made(after("db"), failing("DependencyNotReady")), {
    "Kustomization/db": made({}, { status: "Unknown" }),
  })
  expect(lines(found)).toEqual(["root: waiting", "  db: progressing"])
  expect(found.note).toBe("")
  const ready = chain(made(after("db"), failing("DependencyNotReady")), {
    "Kustomization/db": made({}),
  })
  expect([ready.state, ready.blocked]).toEqual(["waiting", false])
  expect(ready.note).toContain("Every dependency is ready now")
})

it("when a source cannot be fetched, waits if the source is stopped and is its own failure if the source is ready", () => {
  const root = made({ ...git, ...after("db") }, failing("ArtifactFailed"))
  const db = { "Kustomization/db": made({}, failing("BuildFailed")) }
  expect(lines(chain(root, { ...db, "GitRepository/repo": null }))).toEqual([
    "root: waiting",
    "  repo: missing !",
    "  db: failed !",
  ])
  // A dependency failure is not the reason for a fetch failure.
  expect(chain(root, { ...db, "GitRepository/repo": made({}) })).toMatchObject({
    state: "failed",
    blocked: true,
  })
  expect(
    chain(root, { ...db, "GitRepository/repo": "forbidden" }),
  ).toMatchObject({ state: "waiting", blocked: false })
})

it("follows a HelmRelease through the source and the intermediate HelmChart, and marks only the real origin", () => {
  const spec = {
    chart: { spec: { sourceRef: { kind: "HelmRepository", name: "charts" } } },
  }
  const repository = { sourceRef: { kind: "HelmRepository", name: "charts" } }
  const root = made(spec, {
    ...failing("SourceNotReady"),
    helmChart: "flux/root-chart",
  })
  for (const reason of ["SourceUnavailable", "NoSourceArtifact"])
    expect(
      lines(
        chain(
          root,
          {
            "HelmRepository/charts": made({}, failing("Failed")),
            "HelmChart/root-chart": made(repository, failing(reason)),
          },
          "HelmRelease",
        ),
      ),
    ).toEqual([
      "root: waiting",
      "  charts: failed !",
      "  root-chart: waiting",
      "    charts: failed !",
    ])
  // Only the chart is failing.
  expect(
    lines(
      chain(
        root,
        {
          "HelmRepository/charts": made({}),
          "HelmChart/root-chart": made(
            repository,
            failing("InvalidChartReference"),
          ),
        },
        "HelmRelease",
      ),
    ),
  ).toEqual([
    "root: waiting",
    "  charts: ready",
    "  root-chart: failed !",
    "    charts: ready",
  ])
})

it("treats an OCI HelmRepository as ready if it exists, since it has no status", () => {
  const root = made(
    { chart: { spec: { sourceRef: { kind: "HelmRepository", name: "oci" } } } },
    {},
  )
  const states = (type?: string) =>
    chain(
      root,
      { "HelmRepository/oci": { metadata: {}, spec: { type } } },
      "HelmRelease",
    ).children[0].state
  expect(states("oci")).toBe("ready")
  expect(states()).toBe("progressing")
})

it("separates suspended objects from failures, and marks them only when suspended while not ready", () => {
  const found = chain(
    made(after("done", "stuck"), failing("DependencyNotReady")),
    {
      "Kustomization/done": made({ suspend: true }),
      "Kustomization/stuck": made({ suspend: true }, failing("BuildFailed")),
    },
  )
  expect(lines(found)).toEqual([
    "root: waiting",
    "  done: suspended",
    "  stuck: suspended !",
  ])
  // A source that is ready, even if suspended, is not the reason for a fetch failure.
  expect(
    chain(made(git, failing("ArtifactFailed")), {
      "GitRepository/repo": made({ suspend: true }),
    }).state,
  ).toBe("failed")
})

it("treats cycles, readyExpr, unreadable dependencies and anything past the limit as undecidable", () => {
  const found = chain(
    made(
      {
        dependsOn: [
          { name: "a" },
          { name: "expr", readyExpr: "dep.status.ok" },
          { name: "secret" },
          { name: "far" },
        ],
      },
      failing("DependencyNotReady"),
    ),
    {
      "Kustomization/a": made(after("b"), failing("DependencyNotReady")),
      "Kustomization/b": made(after("a"), failing("DependencyNotReady")),
      "Kustomization/expr": made({}, failing("BuildFailed")),
      "Kustomization/secret": "no access",
    },
  )
  expect(lines(found)).toEqual([
    "root: waiting",
    "  a: waiting",
    "    b: waiting",
    "      a: unknown",
    "  expr: unknown",
    "  secret: unknown",
    "  far: unknown",
  ])
  const [a, expr, secret, far] = found.children
  expect(a.children[0].children[0].note).toBe(
    "Circular dependency: Kustomization/a → Kustomization/b → Kustomization/a",
  )
  expect(expr.note).toContain("Its own Ready condition is not met")
  expect(secret.note).toContain("no access")
  expect(far.note).toContain("first 40")
})

it("reads upstream references, filling in omitted values", () => {
  const refs = (kind: string, object: unknown) =>
    upstreamOf(object, refOf(kind, "root")).map(
      ({ role, ref }) => `${role} ${ref.kind} ${ref.namespace}/${ref.name}`,
    )
  expect(
    refs("Kustomization", {
      spec: {
        sourceRef: { kind: "Bucket", name: "b", namespace: "other" },
        dependsOn: [
          { name: "x" },
          { name: "y", namespace: "z" },
          { name: "x" },
        ],
      },
    }),
  ).toEqual([
    "source Bucket other/b",
    "dependency Kustomization flux/x",
    "dependency Kustomization z/y",
  ])
  const chart = { spec: { sourceRef: { kind: "HelmRepository", name: "r" } } }
  expect(
    refs("HelmRelease", { spec: { chart }, status: { helmChart: "ns/c" } }),
  ).toEqual(["source HelmRepository flux/r", "chart HelmChart ns/c"])
  expect(
    refs("HelmRelease", {
      spec: { chart },
      status: { helmChart: "OCIRepository/ns/c" },
    }),
  ).toEqual(["source HelmRepository flux/r", "chart OCIRepository ns/c"])
  expect(refs("HelmRelease", { spec: { chart } })).toEqual([
    "source HelmRepository flux/r",
  ])
  expect(
    refs("HelmRelease", {
      spec: { chartRef: { kind: "OCIRepository", name: "o" } },
    }),
  ).toEqual(["source OCIRepository flux/o"])
  expect(
    refs("HelmRelease", {
      spec: { chartRef: { kind: "HelmChart", name: "c" } },
    }),
  ).toEqual(["chart HelmChart flux/c"])
  expect(refs("GitRepository", { spec: chart.spec })).toEqual([])
})

it("reads upstream only for objects that are not ready and for HelmChart", () => {
  expect(expands(made({}), refOf("Kustomization", "a"))).toBe(false)
  expect(expands(made({}), refOf("HelmChart", "a"))).toBe(true)
  expect(
    expands(made({}, failing("BuildFailed")), refOf("Kustomization", "a")),
  ).toBe(true)
})
