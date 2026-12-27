import { describe, expect, it } from "vitest"
import { ownedFields } from "@/domain/managed-fields"
import { recentKinds, recentWrites, writesOf } from "@/domain/recent-writes"
import { POD_KIND, type ResourceKind } from "@/domain/resource"

const kind = (group: string, name: string): ResourceKind => ({
  ...POD_KIND,
  group,
  kind: name,
  plural: `${name.toLowerCase()}s`,
})
const row = (name: string, managedFields: object[]) => ({
  key: name,
  name,
  namespace: "a",
  cells: [name],
  object: { metadata: { managedFields } },
})
const written = (time: string, extra: object = {}) => ({
  manager: "kubectl",
  time,
  fieldsV1: { "f:data": { "f:password": {} } },
  ...extra,
})

describe("recent writes", () => {
  it("does not automatically read Secrets or kinds that controllers keep writing", () => {
    const kinds = [
      POD_KIND,
      kind("", "Secret"),
      kind("", "Endpoints"),
      kind("", "Event"),
      kind("coordination.k8s.io", "Lease"),
      kind("discovery.k8s.io", "EndpointSlice"),
      { ...kind("", "Node"), namespaced: false },
    ]
    expect(recentKinds(kinds).map((found) => found.kind)).toEqual(["Pod"])
  })

  it("makes one line of the last write excluding subresources, keeping only field names", () => {
    const { writes, untimed } = writesOf(POD_KIND, {
      columns: [],
      truncated: false,
      rows: [
        row("a", [
          written("2026-01-01T00:00:00Z"),
          written("2026-01-03T00:00:00Z", { subresource: "status" }),
          written("2026-01-02T00:00:00Z", { manager: "helm" }),
        ]),
        row("status-only", [
          written("2026-01-01T00:00:00Z", { subresource: "status" }),
        ]),
        row("no-record", []),
      ],
    })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      name: "a",
      manager: "helm",
      at: "2026-01-02T00:00:00Z",
    })
    expect(ownedFields(writes[0])).toEqual(["data.password"])
    expect(untimed).toBe(1)
  })

  it("lists those within the period, newest first", () => {
    const at = (name: string, time: string) => ({
      ...writesOf(POD_KIND, {
        columns: [],
        truncated: false,
        rows: [row(name, [written(time)])],
      }).writes[0],
    })
    const writes = [
      at("old", "2026-01-01T00:00:00Z"),
      at("new", "2026-01-08T11:30:00Z"),
      at("mid", "2026-01-07T13:00:00Z"),
    ]
    const now = Date.parse("2026-01-08T12:00:00Z")
    const names = (period: "hour" | "day" | "all") =>
      recentWrites(writes, period, now).rows.map(({ name }) => name)
    expect(names("hour")).toEqual(["new"])
    expect(names("day")).toEqual(["new", "mid"])
    expect(names("all")).toEqual(["new", "mid", "old"])
  })
})
