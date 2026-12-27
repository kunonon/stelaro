import { expect, it } from "vitest"
import {
  appLabelOf,
  isLabelKey,
  labelKeys,
  labelsOf,
  labelValues,
} from "@/domain/row-labels"

const row = (object: unknown) => ({
  key: "",
  name: "",
  namespace: null,
  cells: [],
  object,
})

it("rows without labels are empty, and rows without metadata are undecidable (null)", () => {
  expect(labelsOf(row({ metadata: {} }))?.size).toBe(0)
  expect(labelsOf(row({}))).toBeNull()
  expect(labelsOf(row(undefined))).toBeNull()
})

it("lists keys and values by how many rows have them", () => {
  const rows = [{ b: "1" }, { a: "x", b: "2" }, { b: "2" }].map((labels) =>
    row({ metadata: { labels } }),
  )
  expect(labelKeys(rows)).toEqual(["b", "a"])
  expect(labelValues(rows, "b")).toEqual(["2", "1"])
})

it("validates label key shape the same way as Kubernetes", () => {
  for (const key of ["app", "example.com/app.name_1", "A1"])
    expect(isLabelKey(key), key).toBe(true)
  for (const key of ["", "app!", "-a", "a-", "/a", "Ex.com/a", "a/b/c", "a/"])
    expect(isLabelKey(key), key).toBe(false)
})

it("looks at instance first for app labels, then part-of", () => {
  const labels = (values: Record<string, string>) =>
    appLabelOf({ metadata: { labels: values } })
  const instance = "app.kubernetes.io/instance"
  const partOf = "app.kubernetes.io/part-of"
  expect(labels({ [partOf]: "shop", [instance]: "web" })).toEqual({
    key: instance,
    value: "web",
  })
  expect(labels({ [partOf]: "shop", [instance]: "" })).toEqual({
    key: partOf,
    value: "shop",
  })
  expect(labels({ app: "web" })).toBeNull()
  expect(appLabelOf(null)).toBeNull()
})
