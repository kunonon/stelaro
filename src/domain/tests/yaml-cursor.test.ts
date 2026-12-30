import { describe, expect, it } from "vitest"
import { cursorField, readFields } from "@/domain/yaml-cursor"

// Makes | in the body the cursor position.
function at(marked: string) {
  const offset = marked.indexOf("|")
  const text = marked.slice(0, offset) + marked.slice(offset + 1)
  const before = marked.slice(0, offset).split("\n")
  const found = cursorField(
    readFields(text),
    before.length,
    before[before.length - 1].length + 1,
  )
  return (
    found && {
      path: found.path.join("/"),
      at: found.at,
      range: [found.range.startColumn, found.range.endColumn],
      siblings: found.siblings,
    }
  )
}

describe("cursorField", () => {
  it("returns the path to the field and the ranges of keys and values", () => {
    expect(at("spec:\n  repl|icas: 3 # three\n  paused: true")).toEqual({
      path: "spec/replicas",
      at: "key",
      range: [3, 11],
      siblings: ["paused"],
    })
    expect(at("spec:\n  replicas: |3 # three")).toEqual({
      path: "spec/replicas",
      at: "value",
      range: [13, 14],
      siblings: [],
    })
    // Inside a comment, and after a value.
    expect(at("spec:\n  replicas: 3 # thr|ee")).toBeNull()
    expect(at("# spec|")).toBeNull()
  })

  it("counts list elements even when written differently", () => {
    const nested =
      "spec:\n  containers:\n    - name: a\n      image: x\n    - name: b\n      im|age: y"
    expect(at(nested)?.path).toBe("spec/containers/1/image")
    // A list at the same indentation as its key.
    const flat =
      "spec:\n  containers:\n  - name: a\n  - name: b\n    im|age: y\n  nodeName: n"
    expect(at(flat)?.path).toBe("spec/containers/1/image")
    expect(at(flat.replace("|", "").replace("nodeName", "node|Name"))).toEqual({
      path: "spec/nodeName",
      at: "key",
      range: [3, 11],
      siblings: ["containers"],
    })
    // Nested lists.
    expect(at("a:\n- - x: 1\n  - y|: 2")?.path).toBe("a/0/1/y")
  })

  it("on an empty line, returns the parent with matching indentation", () => {
    const body = "spec:\n  replicas: 1\n  template:\n    spec:\n      a: 1\n"
    expect(at(`${body}  |`)).toMatchObject({
      path: "spec",
      at: "new",
      siblings: ["replicas", "template"],
    })
    expect(at(`${body}      |`)?.path).toBe("spec/template/spec")
    expect(at(`${body}|`)?.path).toBe("")
    // Cannot write under a value or at indentation not matching a child.
    expect(at("replicas: 1\n  |")).toBeNull()
    expect(at(`${body}     |`)).toBeNull()
    // With no children, any deeper indentation works.
    expect(at("spec:\n    |")?.path).toBe("spec")
    // Keys on later lines count among those written.
    expect(at("spec:\n  |\n  replicas: 1")?.siblings).toEqual(["replicas"])
  })

  it("for a half-typed name, returns parent and range even if syntax is broken", () => {
    expect(at("spec:\n  repl|\n  paused: true\nbad: [")).toEqual({
      path: "spec",
      at: "new",
      range: [3, 7],
      siblings: ["paused"],
    })
    expect(at("spec:\n  containers:\n    - im|")).toMatchObject({
      path: "spec/containers/0",
      at: "new",
      range: [7, 9],
    })
    expect(at("spec:\n  containers:\n    - name: a\n    - |")?.path).toBe(
      "spec/containers/1",
    )
    expect(at("spec:\n  containers:\n    - name: a\n      |")?.path).toBe(
      "spec/containers/0",
    )
  })

  it("after a key without value, returns the position to write the value", () => {
    expect(at("spec:\n  type: |")).toMatchObject({
      path: "spec/type",
      at: "value",
      range: [9, 9],
    })
    // Can write before a comment, not inside it.
    const commented = (cursor: string) =>
      at(`spec:\n  type: ${cursor}`)?.range ?? null
    expect(commented("|# ClusterIP")).toEqual([9, 9])
    expect(commented("|  # ClusterIP")).toEqual([9, 9])
    expect(commented("  |# ClusterIP")).toEqual([11, 11])
    expect(commented("#| ClusterIP")).toBeNull()
    expect(commented("# Cluster|IP")).toBeNull()
    expect(commented("# ClusterIP|")).toBeNull()
    const direct = cursorField(readFields("type:"), 1, 6)
    expect(direct).toMatchObject({ at: "value" })
  })

  it("does not decide inside block strings, { } and [ ]", () => {
    const block = "data:\n  a: |2\n".replace("|2", ">-")
    expect(at(`${block}    key|: 1\n  b: 2`)).toBeNull()
    expect(at(`${block}    x: 1\n  b|: 2`)?.path).toBe("data/b")
    // An empty line after a string can be written after dedenting.
    expect(at(`${block}    x: 1\n  |`)?.path).toBe("data")
    expect(at(`${block}    x: 1\n    |`)).toBeNull()
    expect(at("args: [a|, b]")).toBeNull()
    expect(at("a: {\n  b|: 1\n}\nc: 1")).toBeNull()
    expect(at("a: {\n  b: 1\n}\nc|: 1")?.path).toBe("c")
    expect(at("args|: [a, b]")?.path).toBe("args")
  })

  it("reads quoted keys and documents after separators", () => {
    expect(
      at('metadata:\n  annotations:\n    "example.com/a b": |x')?.path,
    ).toBe("metadata/annotations/example.com/a b")
    expect(at("a:\n  'it''s': |1")?.path).toBe("a/it's")
    expect(at("a:\n  b: 1\n---\nc|: 1")?.path).toBe("c")
    expect(at("image: http://exa|mple.com/a")?.path).toBe("image")
  })
})
