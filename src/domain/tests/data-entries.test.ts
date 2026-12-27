import { expect, it } from "vitest"
import { encodeBase64, encodeText } from "@/domain/base64"
import { editData } from "@/domain/data-edit"
import {
  changedKeysNote,
  DATA_LIMIT,
  dataEntries,
  dataKeyProblem,
  dataSize,
  endsWithNewline,
  forInput,
  fromInput,
  lineEndings,
  withoutValues,
} from "@/domain/data-entries"
import { parseManifest, toYaml } from "@/domain/manifest"

const BINARY = new Uint8Array([0xff, 0x00, 0x10])
const configMap = (rest: object) => ({
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "a" },
  ...rest,
})
const secret = (rest: object) => ({
  apiVersion: "v1",
  kind: "Secret",
  metadata: { name: "a" },
  type: "Opaque",
  ...rest,
})
const valueIn = (text: string) => parseManifest(text).value
const edited = (...args: Parameters<typeof editData>): string => {
  const result = editData(...args)
  if ("error" in result) throw new Error(result.error)
  return result.text
}

it("decodes Secret values and reports only the size for values unreadable as text", () => {
  const entries = dataEntries(
    secret({
      data: {
        password: encodeText("パス\n"),
        blob: encodeBase64(BINARY),
        control: encodeText("a\u0000b"),
        broken: "!!",
        token: encodeText("old"),
      },
      stringData: { token: "new" },
    }),
  )
  expect(
    entries.map(({ key, field, size, text }) => [key, field, size, text]),
  ).toEqual([
    ["password", "data", 7, "パス\n"],
    ["blob", "data", 3, null],
    ["control", "data", 3, null],
    ["broken", "data", null, null],
    // The API server uses the stringData value.
    ["token", "stringData", 3, "new"],
  ])
  expect(endsWithNewline("a\n")).toBe(true)
  expect(endsWithNewline("a")).toBe(false)
})

it("reads ConfigMap data as text and binaryData decoded", () => {
  expect(
    dataEntries(
      configMap({
        data: { color: "red" },
        binaryData: { logo: encodeBase64(BINARY) },
      }),
    ).map(({ key, size, text }) => [key, size, text]),
  ).toEqual([
    ["color", 3, "red"],
    ["logo", 3, null],
  ])
  // A kind with the same name in another group is not targeted.
  expect(
    dataEntries({ apiVersion: "x/v1", kind: "Secret", data: { a: "b" } }),
  ).toEqual([])
})

it("comments and other lines survive a value change, and reverting gives the original body", () => {
  const data = { "app.conf": "a: 1\nb: 2\n", color: "red", empty: "" }
  const base = configMap({ data })
  const text = toYaml(base)
  const commented = text.replace("color: red", "color: red # note")
  const changed = edited(commented, [{ key: "color", text: "007" }])
  expect(changed).toContain('color: "007" # note')
  expect(changed).toContain("b: 2")
  expect(valueIn(changed)).toEqual({
    ...base,
    data: { ...data, color: "007" },
  })
  expect(edited(changed, [{ key: "color", restore: base }])).toBe(commented)

  const once = edited(text, [{ key: "app.conf", text: "x" }])
  expect(edited(once, [{ key: "app.conf", restore: base }])).toBe(text)
})

it("writes Secret values to the existing field, and reverting an added key removes the whole field", () => {
  const base = secret({ data: { a: encodeText("1") } })
  const text = toYaml(base)
  expect(valueIn(edited(text, [{ key: "a", text: "2\r\n" }]))).toEqual(
    secret({ data: { a: encodeText("2\r\n") } }),
  )
  const plain = toYaml(secret({ stringData: { a: "1", b: "2" } }))
  expect(valueIn(edited(plain, [{ key: "a", text: "3" }]))).toEqual(
    secret({ stringData: { a: "3", b: "2" } }),
  )
  // File content goes into data, and the same key in the overriding stringData is deleted.
  const bytes = new TextEncoder().encode("file")
  expect(valueIn(edited(plain, [{ key: "a", bytes }]))).toEqual(
    secret({ stringData: { b: "2" }, data: { a: encodeText("file") } }),
  )
  const bare = toYaml(secret({}))
  const added = edited(bare, [{ key: "a", bytes }])
  expect(edited(added, [{ key: "a", restore: secret({}) }])).toBe(bare)
})

it("a file added to a ConfigMap gets a field by content, never leaving the same key in both", () => {
  const text = toYaml(configMap({ data: { a: "1" } }))
  const binary = edited(text, [{ key: "a", bytes: BINARY }])
  expect(valueIn(binary)).toEqual(
    configMap({ binaryData: { a: encodeBase64(BINARY) } }),
  )
  expect(
    valueIn(
      edited(binary, [{ key: "a", bytes: new TextEncoder().encode("x") }]),
    ),
  ).toEqual(configMap({ data: { a: "x" } }))
  // Can add to an empty data: {} too.
  expect(
    edited(toYaml(configMap({ data: {} })), [
      { key: "a", bytes: new TextEncoder().encode("x\ny\n") },
    ]),
  ).toContain("data:\n  a: |\n    x\n    y\n")
})

it("in the TLS shape, writes type too", () => {
  const text = toYaml(secret({ stringData: {} }))
  const bytes = new TextEncoder().encode("pem")
  expect(
    valueIn(
      edited(
        text,
        [
          { key: "tls.crt", bytes },
          { key: "tls.key", bytes },
        ],
        "kubernetes.io/tls",
      ),
    ),
  ).toMatchObject({
    type: "kubernetes.io/tls",
    data: { "tls.crt": encodeText("pem"), "tls.key": encodeText("pem") },
  })
})

it("does not rewrite bodies with anchors or unreadable bodies, and keeps values out of the reason", () => {
  for (const text of [
    "apiVersion: v1\nkind: ConfigMap\ndata:\n  a: &x mark-1\n  b: *x\n",
    "apiVersion: v1\nkind: ConfigMap\ndata: [mark-1\n",
    "apiVersion: v1\nkind: Pod\n",
    "apiVersion: v1\nkind: ConfigMap\n---\nkind: Pod\n",
  ]) {
    const result = editData(text, [{ key: "a", text: "mark-2" }])
    expect(result).toHaveProperty("error")
    expect(JSON.stringify(result)).not.toContain("mark-")
  }
})

it("describes the names of changed keys. Keys merely moved to stringData are not counted", () => {
  const before = secret({
    data: { a: encodeText("1"), b: encodeText("2"), c: encodeText("3") },
  })
  const after = secret({
    data: { b: encodeText("9"), d: encodeText("4") },
    stringData: { a: "1" },
  })
  expect(changedKeysNote(before, after)).toBe(
    "Keys changed: b. Keys added: d. Keys removed: c.",
  )
  expect(changedKeysNote(before, before)).toBe("")
})

it("reports a body error when the total of values exceeds 1 MiB", () => {
  const problems = (size: number) =>
    parseManifest(toYaml(configMap({ data: { a: "x".repeat(size) } }))).problems
  expect(dataSize(configMap({ data: { a: "あ" } }))).toBe(3)
  expect(problems(DATA_LIMIT)).toEqual([])
  expect(problems(DATA_LIMIT + 1)).toMatchObject([
    {
      severity: "error",
      message:
        "The values add up to 1,048,577 bytes. A ConfigMap can hold at most 1,048,576 bytes (1 MiB).",
    },
  ])
})

it("preserves line ending style", () => {
  expect(["a\nb", "a\r\nb\r\n", "a\r\nb\n", "a\rb"].map(lineEndings)).toEqual([
    "lf",
    "crlf",
    "mixed",
    "mixed",
  ])
  expect(fromInput(`${forInput("a\r\nb")}\nc`, "a\r\nb")).toBe("a\r\nb\r\nc")
  expect(fromInput("a\nb", "a")).toBe("a\nb")
})

it("reports unusable key names", () => {
  expect(["app.conf", "_A-1", ".env"].map(dataKeyProblem)).toEqual(["", "", ""])
  for (const key of ["", ".", "..a", "a b", "日本", "a".repeat(254)])
    expect(dataKeyProblem(key)).not.toBe("")
})

it("removes Secret values from the API server reason", () => {
  const value = secret({
    data: { a: encodeText('pa"ss\nsecond-line'), b: encodeText("old-value") },
    stringData: { b: "new-value" },
  })
  const encoded = encodeText("old-value")
  expect(
    withoutValues(
      `denied: "pa\\"ss\\nsecond-line", second-line, new-value, old-value, ${encoded}, field data.a`,
      [value],
    ),
  ).toBe(
    'denied: "<hidden>", <hidden>, <hidden>, <hidden>, <hidden>, field data.a',
  )
  // ConfigMap values are not secrets.
  expect(
    withoutValues("bad value red1", [configMap({ data: { a: "red1" } })]),
  ).toBe("bad value red1")
})
