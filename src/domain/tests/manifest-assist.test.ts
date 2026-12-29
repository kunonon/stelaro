import { describe, expect, it } from "vitest"
import { completeAt, hoverAt } from "@/domain/manifest-assist"
import { kindSchema } from "@/domain/schema"
import { DEPLOYMENT, WIDGET } from "./kind-definitions"

const schemaOf = (group: string, version: string, kind: string) =>
  kind === "Deployment" && group === "apps"
    ? kindSchema({ group, version, kind }, DEPLOYMENT)
    : kind === "Widget"
      ? kindSchema({ group, version, kind }, WIDGET)
      : null

// The | in the body is the cursor position.
function at(marked: string): [string, number, number] {
  const before = marked.slice(0, marked.indexOf("|")).split("\n")
  return [
    marked.replace("|", ""),
    before.length,
    before[before.length - 1].length + 1,
  ]
}
const HEAD = "apiVersion: apps/v1\nkind: Deployment\n"
const complete = (marked: string) => completeAt(...at(marked), schemaOf)
// The body after inserting the chosen candidate. As in Monaco, the line's indentation is added from
// the second line.
function chosen(marked: string, label: string) {
  const [text, line] = at(marked)
  const found = complete(marked)
  const item = found?.items.find((item) => item.label === label)
  if (!found || !item) throw new Error(`no candidate: ${label}`)
  const lines = text.split("\n")
  const current = lines[line - 1]
  const indent = (/^ */.exec(current) ?? [""])[0]
  lines[line - 1] =
    current.slice(0, found.range.startColumn - 1) +
    item.insert.replace(/\n/g, `\n${indent}`) +
    current.slice(found.range.endColumn - 1)
  return lines.join("\n")
}

describe("hoverAt", () => {
  it("returns the description of the field under the cursor from the definition of the body's kind", () => {
    expect(hoverAt(...at(`${HEAD}spec:\n  repl|icas: 3`), schemaOf)).toEqual({
      range: { startLine: 4, startColumn: 3, endLine: 4, endColumn: 11 },
      lines: ["spec.replicas: integer", "Number of desired pods."],
    })
    // A kind whose definition has not been read, and an empty line.
    expect(hoverAt(...at("apiVersion: v1\nki|nd: Pod"), schemaOf)).toBeNull()
    expect(hoverAt(...at(`${HEAD}spec:\n  |`), schemaOf)).toBeNull()
  })
})

describe("completeAt", () => {
  it("lists writable fields, required ones first, excluding those already written", () => {
    expect(
      complete(`${HEAD}spec:\n  |\n  replicas: 1`)?.items.map(
        ({ label, detail }) => [label, detail],
      ),
    ).toEqual([
      ["selector", "object, required"],
      ["template", "object, required"],
      ["paused", "boolean"],
    ])
    // Shown even when the syntax of other lines is broken.
    expect(complete(`${HEAD}bad: [\nspec:\n  |`)).toBeNull()
    expect(
      complete(`${HEAD}spec:\n  re|\nbad: "x`)?.items.map(({ label }) => label),
    ).toContain("replicas")
  })

  it("matches the inserted form to the field type", () => {
    expect(chosen(`${HEAD}spec:\n  rep|`, "replicas")).toBe(
      `${HEAD}spec:\n  replicas: `,
    )
    expect(chosen(`${HEAD}spec:\n  |`, "template")).toBe(
      `${HEAD}spec:\n  template:\n    `,
    )
    // Inside an array element, the "- " is indented too.
    const pod = `${HEAD}spec:\n  template:\n    spec:\n`
    expect(chosen(`${pod}      containers:\n        - |`, "ports")).toBe(
      `${pod}      containers:\n        - ports:\n            - `,
    )
    // Where an array is first being written, the element marker is inserted as well.
    expect(chosen(`${pod}      containers:\n        |`, "name")).toBe(
      `${pod}      containers:\n        - name: `,
    )
    // While fixing a name, the value after it is kept.
    expect(chosen(`${HEAD}spec:\n  replc|as: 3`, "replicas")).toBe(
      `${HEAD}spec:\n  replicas: 3`,
    )
  })

  it("suggests the allowed values, adding a space right after a colon", () => {
    const widget = "apiVersion: example.com/v1\nkind: Widget\nspec:\n"
    expect(chosen(`${widget}  mode: |`, "Safe")).toBe(`${widget}  mode: Safe`)
    expect(chosen(`${widget}  mode:|`, "Safe")).toBe(`${widget}  mode: Safe`)
    expect(chosen(`${widget}  mode: F|ast # x`, "Safe")).toBe(
      `${widget}  mode: Safe # x`,
    )
    // Does not join with a comment right after (a template line).
    expect(chosen(`${widget}  mode: |# string`, "Safe")).toBe(
      `${widget}  mode: Safe # string`,
    )
    expect(chosen(`${HEAD}spec:\n  paused: |# boolean`, "true")).toBe(
      `${HEAD}spec:\n  paused: true # boolean`,
    )
    expect(complete(`${widget}  host: |`)?.items).toEqual([])
    const filters = (value: string) =>
      complete(`${widget}  mode: ${value}`)?.items.map(({ filter }) => filter)
    // With an already chosen value or inside empty quotes, other values remain too. A half-typed
    // value filters.
    expect(filters("Fas|t")).toEqual(["Fast", "Fast"])
    expect(filters('"|"')).toEqual(['""', '""'])
    expect(filters('"S|"')).toEqual(['"Fast', '"Safe'])
    expect(filters("S|")).toEqual(["Fast", "Safe"])
  })

  it("suggests nothing outside the definition or inside a block string", () => {
    expect(complete("apiVersion: v1\nkind: Pod\nspec:\n  |")).toBeNull()
    expect(
      complete(`${HEAD}metadata:\n  annotations:\n    a: >-\n      na|`),
    ).toBeNull()
  })
})
