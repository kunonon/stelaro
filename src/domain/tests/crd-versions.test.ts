import { describe, expect, it } from "vitest"
import { crdListKind, crdVersionsOf, lastWriters } from "@/domain/crd-versions"

const crd = (versions: object[], storedVersions: string[] = []) => ({
  spec: {
    group: "example.com",
    scope: "Namespaced",
    names: { plural: "widgets", kind: "Widget" },
    versions,
  },
  status: { storedVersions },
})

describe("crdVersionsOf and crdListKind", () => {
  it("returns the state per version and whether it remains in storedVersions", () => {
    expect(
      crdVersionsOf(
        crd(
          [
            {
              name: "v1beta1",
              served: false,
              deprecated: true,
              deprecationWarning: "use v1",
            },
            { name: "v1", served: true, storage: true },
          ],
          ["v1beta1", "v1"],
        ),
      ),
    ).toEqual([
      {
        name: "v1beta1",
        served: false,
        storage: false,
        deprecated: true,
        warning: "use v1",
        stored: true,
      },
      {
        name: "v1",
        served: true,
        storage: true,
        deprecated: false,
        warning: "",
        stored: true,
      },
    ])
  })

  it("if the storage version is not served, reads with a served version", () => {
    expect(
      crdListKind(
        crd([
          { name: "v1", served: false, storage: true },
          { name: "v2", served: true },
        ]),
      ),
    ).toMatchObject({ version: "v2", plural: "widgets", namespaced: true })
    expect(crdListKind(crd([{ name: "v1", served: false }]))).toBeNull()
  })
})

describe("lastWriters", () => {
  const row = (name: string, ...managedFields: object[]) => ({
    name,
    namespace: "shop",
    object: { metadata: { managedFields } },
  })
  const write = (manager: string, version: string, time: string) => ({
    manager,
    apiVersion: `example.com/${version}`,
    time,
  })

  it("summarizes resource count and last time per version and writer", () => {
    const result = lastWriters(
      [
        row(
          "a",
          write("ci", "v1beta1", "2026-12-01T00:00:00Z"),
          write("ci", "v1beta1", "2026-12-02T00:00:00Z"),
          write("kubectl", "v1", "2026-12-03T00:00:00Z"),
        ),
        row("b", write("ci", "v1beta1", "2026-12-05T00:00:00Z")),
        row("c"),
        // Records written as another group are not counted.
        row("d", { manager: "x", apiVersion: "v1" }),
      ],
      "example.com",
    )
    expect(result).toMatchObject({ total: 4, unrecorded: 2 })
    expect(
      result.writers.map((writer) => [
        writer.version,
        writer.manager,
        writer.resources.map(({ name }) => name),
        writer.last,
      ]),
    ).toEqual([
      ["v1", "kubectl", ["a"], "2026-12-03T00:00:00Z"],
      ["v1beta1", "ci", ["a", "b"], "2026-12-05T00:00:00Z"],
    ])
  })
})
