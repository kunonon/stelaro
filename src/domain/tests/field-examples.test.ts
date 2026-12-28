import { describe, expect, it } from "vitest"
import {
  type ExampleTarget,
  exampleTarget,
  type FieldExample,
  placeExample,
} from "@/domain/field-examples"
import { parseManifest } from "@/domain/manifest"

function at(marked: string): [string, number, number] {
  const before = marked.slice(0, marked.indexOf("|")).split("\n")
  return [
    marked.replace("|", ""),
    before.length,
    before[before.length - 1].length + 1,
  ]
}
const example = (
  value: FieldExample["value"],
  key: string | null = null,
): FieldExample => ({ key, value, count: 1, names: [] })

// The body after the example is inserted at the field under the cursor.
function placed(marked: string, chosen: FieldExample) {
  const [text, line, column] = at(marked)
  const target = exampleTarget(text, line, column) as ExampleTarget
  return replaced(text, placeExample(text, target, chosen))
}
function replaced(text: string, edit: ReturnType<typeof placeExample>) {
  if (!edit) return null
  const lines = text.split("\n")
  const offset = (line: number, column: number) =>
    lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0) + column - 1
  const { startLine, startColumn, endLine, endColumn } = edit.range
  return (
    text.slice(0, offset(startLine, startColumn)) +
    edit.text +
    text.slice(offset(endLine, endColumn))
  )
}

describe("exampleTarget", () => {
  it("targets only single values and label and annotation blocks", () => {
    expect(exampleTarget(...at("spec:\n  cla|ss: a"))).toMatchObject({
      path: ["spec", "class"],
      label: "spec.class",
    })
    expect(
      exampleTarget(...at("metadata:\n  lab|els:\n    a: b")),
    ).toMatchObject({ label: "metadata.labels" })
    expect(exampleTarget(...at("metadata:\n  labels:\n    |"))).toMatchObject({
      label: "metadata.labels",
    })
    for (const marked of [
      "sp|ec:\n  a: 1",
      "args|: [a]",
      "args:\n  - |a",
      "spec:\n  |",
      "text|: >-\n  a",
      "args|:\n  - a",
      "args|:\n- a",
      'text|: "a\nb: c',
      "# |a",
    ])
      expect(exampleTarget(...at(marked))).toHaveProperty("error")
  })
})

describe("placeExample", () => {
  it("replaces the value with the example value for that field", () => {
    expect(placed("class: a|b # x", example("new"))).toBe("class: new # x")
    expect(placed("class:|", example("new"))).toBe("class: new")
    // It is quoted so that it is read as a string.
    expect(placed("port: |", example("80"))).toBe('port: "80"')
    expect(placed("on: |", example(true))).toBe("on: true")
  })

  it("does not join with a following comment", () => {
    const value = (marked: string, chosen: FieldExample) =>
      parseManifest(placed(marked, chosen) ?? "").value
    expect(placed("size: |# integer", example(3))).toBe("size: 3 # integer")
    expect(placed("size: |  # integer", example(3))).toBe("size:   3 # integer")
    expect(value("si|ze: # integer", example(3))).toEqual({ size: 3 })
    const pair = example("v", "k")
    for (const braces of ["", "{} "])
      expect(placed(`labels|: ${braces}# c\nname: x`, pair)).toBe(
        "labels: # c\n  k: v\nname: x",
      )
    expect(value("labels|:\n  # c\nname: x", pair)).toEqual({
      labels: { k: "v" },
      name: "x",
    })
    expect(placed("labels|:\n  k: # c", pair)).toBe("labels:\n  k: v # c")
  })

  it("replaces the whole of a value that continues onto the next line", () => {
    const pair = example("NEW", "note")
    for (const old of [
      ">-\n    one\n    two",
      "|2-\n    one\n\n    # two",
      "foo bar\n    baz\n\n    qux # x",
      '"foo\n    # bar"',
      "'foo ''\n\n    bar'",
    ]) {
      const text = `annotations:\n  note: ${old}\n  b: c\nname: x`
      const target = exampleTarget(text, 1, 1) as ExampleTarget
      expect(target.path).toEqual(["annotations"])
      const edit = placeExample(text, target, pair)
      expect(edit?.text).toBe("NEW")
      expect(edit?.range).toMatchObject({ startLine: 2, startColumn: 9 })
      expect(replaced(text, edit)).toMatch(
        /^annotations:\n {2}note: NEW( # x)?\n {2}b: c\nname: x$/,
      )
    }
    expect(placed("te|xt: a\n  b\n  # c\nd: 1", example("new"))).toBe(
      "text: new\n  # c\nd: 1",
    )
  })

  it("inserts labels and annotations as pairs", () => {
    const team = example("web", "example.com/team")
    const cases: [string, unknown][] = [
      ["metadata:\n  annotations|:\n    a: b\n  name: x", { a: "b" }],
      ["metadata:\n  annotations|:\n  name: x", {}],
      ["metadata:\n  annotations|: {}\n  name: x", {}],
      ["metadata:\n  annotations:\n    a: b\n    |\n  name: x", { a: "b" }],
      ["metadata:\n  annotations|:\n    example.com/team: old\n  name: x", {}],
    ]
    for (const [marked, others] of cases)
      expect(parseManifest(placed(marked, team) ?? "").value).toEqual({
        metadata: {
          annotations: { ...(others as object), "example.com/team": "web" },
          name: "x",
        },
      })
  })

  it("returns null when the insertion point cannot be decided", () => {
    const [text, line, column] = at("metadata:\n  labels|:\n    a: b")
    const target = exampleTarget(text, line, column) as ExampleTarget
    expect(placeExample("metadata: {}", target, example("b", "a"))).toBeNull()
    expect(
      placeExample("metadata:\n  labels: { a: b }", target, example("c", "b")),
    ).toBeNull()
    for (const old of ["\n    next line", '"open', "{ a: b }", "\n    a: b"])
      expect(
        placeExample(
          `metadata:\n  labels:\n    a: ${old}`.replace(/ \n/, "\n  "),
          target,
          example("b", "a"),
        ),
      ).toBeNull()
  })
})
