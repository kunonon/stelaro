import { expect, it } from "vitest"
import {
  clusterMatches,
  clusterPlan,
  requestCount,
} from "@/domain/cluster-search"
import {
  APPLICATION_KIND,
  NODE_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceTable,
} from "@/domain/resource"
import { withoutNamespaces } from "@/domain/search-query"

const table = (
  columns: string[],
  rows: [string | null, string, ...string[]][],
): ResourceTable => ({
  columns,
  truncated: false,
  rows: rows.map(([namespace, name, ...cells]) => ({
    key: name,
    namespace,
    name,
    cells: [name, ...cells],
  })),
})

it("a kind-specific search is rewritten to that cluster's spelling of the kind and reads per namespace", () => {
  // A cluster where another group also has a kind with the same kind name.
  const app = {
    ...APPLICATION_KIND,
    version: "v2",
    label: "Application (argoproj.io)",
  }
  const kinds = [
    { ...app, group: "other.io", label: "Application (other.io)" },
    app,
  ]
  const plan = clusterPlan(
    "kind=Application (namespace=a OR namespace=b) web",
    APPLICATION_KIND,
    kinds,
  )
  expect(plan).toMatchObject({ kinds: [app], single: true, scope: ["a", "b"] })
  expect(plan?.text).toContain('kind="Application (argoproj.io)"')
  expect(plan && requestCount(plan)).toBe(2)
})

it("a missing kind is null. A kind written by name is looked up in that cluster's kinds", () => {
  expect(
    clusterPlan("kind=Application", APPLICATION_KIND, [POD_KIND]),
  ).toBeNull()
  expect(
    clusterPlan("kind=applications ", "applications", [APPLICATION_KIND]),
  ).toMatchObject({ kinds: [APPLICATION_KIND], text: "kind=Application " })
})

it("a search without a kind reads per searchable kind. With a namespace, only namespaced kinds", () => {
  const all = clusterPlan("web", null, RESOURCE_KINDS)
  // Events are not searched.
  expect(all && requestCount(all)).toBe(RESOURCE_KINDS.length - 1)
  const scoped = clusterPlan("namespace=shop web", null, RESOURCE_KINDS)
  expect(scoped?.kinds.every(({ namespaced }) => namespaced)).toBe(true)
  expect(scoped?.scope).toEqual(["shop"])
})

it("does not apply the search namespace to non-namespaced kinds", () => {
  const plan = clusterPlan("kind=Node namespace=shop", NODE_KIND, [NODE_KIND])
  if (!plan) throw new Error("no plan")
  expect(plan.scope).toEqual([])
  const { groups } = clusterMatches(
    plan,
    [{ kind: NODE_KIND, table: table(["Name"], [[null, "n1"]]) }],
    () => [],
  )
  expect(groups[0].table.rows.map(({ name }) => name)).toEqual(["n1"])
})

it("a column name in any table is read as a field, and kinds without that column are not applied", () => {
  const plan = clusterPlan("status=Running", null, [POD_KIND, NODE_KIND])
  if (!plan) throw new Error("no plan")
  const { groups } = clusterMatches(
    plan,
    [
      {
        kind: POD_KIND,
        table: table(
          ["Name", "Status"],
          [
            ["shop", "web", "Running"],
            ["shop", "db", "Failed"],
          ],
        ),
      },
      { kind: NODE_KIND, table: table(["Name"], [[null, "status=Running"]]) },
    ],
    () => [],
  )
  expect(groups.map(({ kind }) => kind.kind)).toEqual(["Pod"])
  expect(groups[0].table.rows.map(({ name }) => name)).toEqual(["web"])
})

it.each([
  ["kind=Pod namespace=shop web", "kind=Pod web "],
  ["kind=Pod (namespace=a OR namespace=b) web", "kind=Pod web "],
  ["kind=Pod namespace=a OR namespace=b", "kind=Pod "],
  ["namespace=shop", ""],
  // Terms without a decided scope are kept.
  ["kind=Pod NOT namespace=shop", "kind=Pod NOT namespace=shop"],
  ["kind=Pod web", "kind=Pod web"],
  ["namespace=a OR web", "namespace=a OR web"],
])("removes only the namespace specification: %s", (written, expected) => {
  expect(withoutNamespaces(written)).toBe(expected)
})
