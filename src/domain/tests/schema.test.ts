import { describe, expect, it } from "vitest"
import { parseManifest } from "@/domain/manifest"
import {
  checkSchema,
  describeField,
  fieldsAt,
  type KindDefinitions,
  type KindSchema,
  kindSchema,
  templateText,
  valuesAt,
} from "@/domain/schema"
import { DEPLOYMENT, WIDGET } from "./kind-definitions"

const schemaOf = (kind: string, definitions: KindDefinitions): KindSchema => {
  const schema = kindSchema(
    { group: "example.com", version: "v1", kind },
    definitions,
  )
  if (!schema) throw new Error("there should be a definition")
  return schema
}
const deployment = schemaOf("Deployment", DEPLOYMENT)
const widget = schemaOf("Widget", WIDGET)
const messages = (schema: KindSchema, value: unknown, blank = false) =>
  checkSchema(schema, value, { blank }).map(({ message }) => message)

const container = { name: "main", image: "nginx" }
const deploymentOf = (pod: object, spec: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "a", creationTimestamp: null },
  spec: { selector: {}, template: { spec: pod }, ...spec },
})

describe("checkSchema", () => {
  it("reports nothing for a valid body", () => {
    expect(
      messages(
        deployment,
        deploymentOf({
          containers: [
            {
              ...container,
              ports: [
                { containerPort: 80, target: "http" },
                { containerPort: 81, target: 81 },
              ],
              limits: { cpu: 1, memory: "1Gi" },
            },
          ],
          restartPolicy: "Always",
        }),
      ),
    ).toEqual([])
    expect(
      messages(widget, {
        spec: {
          mode: "Fast",
          size: 1,
          host: "",
          port: "http",
          raw: { anything: { x: [1] } },
          either: { a: "1" },
          pod: { apiVersion: "v1", kind: "Pod", spec: { x: 1 } },
          // Integers can also be written to number fields. null is the same as not written.
          parts: [
            { name: "a", tags: [], weight: 1 },
            { name: "b", tags: [], weight: null },
          ],
        },
        // status is not something the user writes.
        status: { anything: 1 },
      }),
    ).toEqual([])
  })

  it("reports unknown fields, type mismatches, disallowed values and missing required fields", () => {
    expect(
      checkSchema(
        deployment,
        deploymentOf(
          {
            containers: [{ image: 1, ports: [{}] }],
            restartPolicy: "Sometimes",
          },
          { replicas: "3", replcas: 2, template: {} },
        ),
      ),
    ).toEqual([
      {
        path: ["spec", "replicas"],
        severity: "warning",
        message: "spec.replicas must be an integer, but this is a string",
      },
      {
        path: ["spec", "replcas"],
        severity: "warning",
        message: "spec.replcas is not a known field of Deployment",
      },
    ])
    expect(
      messages(
        deployment,
        deploymentOf({
          containers: [{ image: 1, ports: [{}] }],
          restartPolicy: "Sometimes",
        }),
      ),
    ).toEqual([
      "spec.template.spec.containers[0].name is required",
      "spec.template.spec.containers[0].image must be a string, but this is an integer",
      "spec.template.spec.containers[0].ports[0].containerPort is required",
      "spec.template.spec.restartPolicy must be one of Always, Never, OnFailure",
    ])
    expect(messages(widget, { spec: { port: true } })).toContain(
      "spec.port must be an integer or a string, but this is true or false",
    )
    expect(messages(widget, { spex: {} })).toEqual([
      "spex is not a known field of Widget",
    ])
  })

  it("reports unknown fields even with condition-only oneOf, anyOf and allOf", () => {
    const properties = { a: { type: "string" }, b: { type: "string" } }
    const check = (conditions: object, spec: object = { properties }) =>
      messages(
        schemaOf("W", {
          root: "W",
          definitions: {
            W: {
              properties: { spec: { type: "object", ...spec, ...conditions } },
            },
          },
        }),
        { spec: { a: "1", zzz: 1 } },
      )
    const unknown = ["spec.zzz is not a known field of W"]
    const branches = [{ required: ["a"] }, { properties: { b: {} } }]
    for (const key of ["oneOf", "anyOf", "allOf"])
      expect(check({ [key]: branches })).toEqual(unknown)
    // Cannot decide for branches explicitly free-form, or definitions whose fields exist only in
    // branches.
    const open = { "x-kubernetes-preserve-unknown-fields": true }
    expect(check({ anyOf: [open] })).toEqual([])
    expect(check({ oneOf: [{ properties }] }, {})).toEqual([])
    expect(check({ allOf: [{ type: "object" }] }, {})).toEqual([])
    expect(check({ "x-kubernetes-embedded-resource": true }, {})).toEqual([])
  })

  it("does not duplicate fields other checks reported, or their parents", () => {
    const found = (metadata: string) =>
      parseManifest(
        `apiVersion: example.com/v1\nkind: Widget\nmetadata: ${metadata}\nspec: 1\n`,
        undefined,
        (value) => checkSchema(widget, value),
      ).problems.map(({ message }) => message)
    const spec = "spec must be a mapping, but this is an integer"
    for (const metadata of ["foo", "{ name: 12 }"])
      expect(found(metadata)).toEqual(["metadata.name is required", spec])
    expect(found("{ name: a, labels: 1 }")).toEqual([
      "metadata.labels must be a mapping, but this is an integer",
      spec,
    ])
  })

  it("reports required fields left empty only on creation", () => {
    const value = {
      spec: { mode: "", size: null, host: "", parts: [], port: "" },
    }
    expect(messages(widget, value, true)).toEqual([
      "spec.mode is required and is still empty",
      "spec.parts is required and is still empty",
      "spec.size is required and is still empty",
      "spec.host is required and is still empty",
    ])
    // For existing objects, the API server may return empty values.
    expect(messages(widget, value)).toEqual([
      "spec.mode must be one of Fast, Safe",
    ])
  })

  it("limits the number of findings even for a large body of the wrong kind", () => {
    const spec = Object.fromEntries(
      Array.from({ length: 300 }, (_, index) => [`x${index}`, 1]),
    )
    expect(messages(widget, { spec }).length).toBeLessThanOrEqual(100)
  })
})

describe("kindSchema", () => {
  it("returns null for kinds without a definition and CRDs without fields", () => {
    const kind = { group: "example.com", version: "v1", kind: "Blob" }
    expect(kindSchema(kind, { root: null, definitions: {} })).toBeNull()
    // The form k3s returns for a CRD without a structural schema.
    expect(
      kindSchema(kind, {
        root: "Blob",
        definitions: {
          Blob: {
            type: "object",
            properties: { apiVersion: {}, kind: {}, metadata: {} },
            "x-kubernetes-preserve-unknown-fields": true,
          },
        },
      }),
    ).toBeNull()
  })
})

describe("describeField", () => {
  it("lists type, required mark, allowed values, default and description", () => {
    expect(describeField(deployment, ["spec", "replicas"])).toEqual([
      "spec.replicas: integer",
      "Number of desired pods.",
    ])
    const port = ["spec", "template", "spec", "containers", 0, "ports", 1]
    expect(describeField(deployment, [...port, "containerPort"])?.[0]).toBe(
      "spec.template.spec.containers[0].ports[1].containerPort: integer, required",
    )
    expect(describeField(deployment, [...port, "protocol"])).toEqual([
      "spec.template.spec.containers[0].ports[1].protocol: string",
      "One of: SCTP, TCP",
      "Default: TCP",
      "The cluster gives no description for this field.",
    ])
    expect(describeField(deployment, [...port, "target"])?.[0]).toMatch(
      /: integer or string$/,
    )
    expect(describeField(deployment, ["metadata", "labels"])?.[0]).toBe(
      "metadata.labels: map[string]string",
    )
    expect(
      describeField(deployment, ["metadata", "labels", "example.com/a"])?.[0],
    ).toBe("metadata.labels[example.com/a]: string")
    // Fields not in the definition, and fields whose contents are not described.
    expect(describeField(deployment, ["spec", "nope"])).toBeNull()
    expect(describeField(widget, ["spec", "raw", "x"])).toBeNull()
  })
})

describe("fieldsAt and valuesAt", () => {
  it("lists required fields first", () => {
    expect(
      fieldsAt(deployment, ["spec", "template", "spec", "containers", 0])?.map(
        ({ name, type, required }) => [name, type, required],
      ),
    ).toEqual([
      ["name", "string", true],
      ["args", "[]string", false],
      ["image", "string", false],
      ["limits", "map[string]string or number", false],
      ["ports", "[]object", false],
    ])
    // Maps with free keys have no fixed fields.
    expect(fieldsAt(deployment, ["metadata", "labels"])).toBeNull()
  })

  it("returns allowed values; booleans have two", () => {
    expect(valuesAt(deployment, ["spec", "paused"])).toEqual([true, false])
    expect(valuesAt(widget, ["spec", "mode"])).toEqual(["Fast", "Safe"])
    expect(valuesAt(widget, ["spec", "port"])).toEqual([])
  })
})

describe("templateText", () => {
  const base = (kind: string) => ({
    apiVersion: "example.com/v1",
    kind,
    metadata: { name: "", namespace: "shop" },
  })
  const without = (text: string) => text.split("\n").slice(5).join("\n")

  it("lists required fields correctly nested, with types and allowed values", () => {
    const text = templateText(widget, base("Widget"))
    expect(
      without(text),
    ).toBe(`# These are the required fields. Press Ctrl+Space (⌘I on macOS) for the others.
spec:
  mode: "" # string, one of: Fast, Safe
  parts: # []object
    - name: "" # string
      tags: [] # []string
  size: # integer
  host: "" # string
  retries: 3 # integer
`)
    // Required fields left empty remain as findings.
    const { value, problems } = parseManifest(text)
    expect(problems.map(({ message }) => message)).toEqual([
      "metadata.name is required",
    ])
    expect(messages(widget, value, true)).toEqual([
      "spec.mode is required and is still empty",
      "spec.size is required and is still empty",
      "spec.host is required and is still empty",
      "spec.parts[0].name is required and is still empty",
      "spec.parts[0].tags is required and is still empty",
    ])
  })

  it("descends even when spec is not required, as in a Pod template", () => {
    expect(without(templateText(deployment, base("Deployment")))).toContain(
      `  template:
    spec:
      containers: # []object
        - name: "" # string`,
    )
  })

  it("without required declarations, lists only field names as comments", () => {
    const gadget = schemaOf("Gadget", {
      root: "Gadget",
      definitions: {
        Gadget: {
          properties: {
            apiVersion: {},
            spec: {
              type: "object",
              properties: {
                color: { type: "string" },
                // Required fields inside optional fields are not listed.
                nested: {
                  type: "object",
                  required: ["x"],
                  properties: { x: { type: "string" } },
                },
              },
            },
          },
        },
      },
    })
    const text = templateText(gadget, base("Gadget"))
    expect(without(text)).toBe(`spec:
  # The definition does not say which of these fields are required.
  # color: string
  # nested: object
`)
    expect(parseManifest(text).value).toMatchObject({ spec: null })
  })

  it("ends with limited depth even if required fields are cyclic", () => {
    const loop = schemaOf("Loop", {
      root: "Loop",
      definitions: {
        Loop: { properties: { spec: { $ref: "#/components/schemas/Node" } } },
        Node: {
          type: "object",
          required: ["next"],
          properties: { next: { $ref: "#/components/schemas/Node" } },
        },
      },
    })
    const text = templateText(loop, base("Loop"))
    expect(text.match(/next:/g)?.length).toBeLessThanOrEqual(8)
    expect(parseManifest(text).value).not.toBeNull()
    // Stops even for references pointing only to itself.
    expect(
      describeField(
        schemaOf("Self", {
          root: "Self",
          definitions: {
            Self: {
              properties: { spec: { $ref: "#/components/schemas/Again" } },
            },
            Again: { $ref: "#/components/schemas/Again" },
          },
        }),
        ["spec"],
      )?.[0],
    ).toBe("spec: any value")
  })
})
