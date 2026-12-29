import { expect, it } from "vitest"
import {
  changedFields,
  revisionTexts,
  templateChanges,
} from "@/domain/revision-diff"

const template = (
  image: string,
  extra: object = {},
  metadata: object = {},
) => ({
  ...extra,
  metadata: { labels: { app: "web" }, ...metadata },
  spec: {
    containers: [
      { name: "app", image, env: [{ name: "DB_PASSWORD", value: image }] },
    ],
  },
})

it("fields added by controllers and empty creationTimestamp appear in neither differences nor text", () => {
  const plain = template("web:1")
  const kept = template(
    "web:1",
    { $patch: "replace" },
    {
      labels: { app: "web", "pod-template-hash": "abc" },
      creationTimestamp: null,
    },
  )
  expect(templateChanges(plain, kept)).toEqual([])
  const [before, after] = revisionTexts(plain, kept)
  expect(after).toBe(before)
  expect(before).not.toContain("creationTimestamp")
})

it("secret values are not shown in the text, but their changes are counted", () => {
  const changes = templateChanges(template("web:1"), template("web:2"))
  expect(changes.map(({ label }) => label)).toEqual([
    "spec.containers[app].image",
    "spec.containers[app].env[DB_PASSWORD].value",
  ])
  const [, after] = revisionTexts(template("web:1"), template("web:2"))
  expect(after).toContain("<hidden, changed>")
  expect(after.match(/web:2/g)).toHaveLength(1)
})

it("with many differing fields, writes only the count of the rest", () => {
  const changes = templateChanges(
    { a: 1, b: 1, c: 1, d: 1, e: 1 },
    { a: 2, b: 2, c: 2, d: 2, e: 2 },
  )
  expect(changedFields(changes)).toBe("a, b, c and 2 more fields")
  expect(changedFields(changes.slice(0, 2))).toBe("a, b")
})
