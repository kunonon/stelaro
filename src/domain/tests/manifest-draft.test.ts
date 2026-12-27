import { describe, expect, it } from "vitest"
import { LAST_APPLIED, parseManifest } from "@/domain/manifest"
import { draftDiffText, draftYaml } from "@/domain/manifest-draft"

const SOURCE = `apiVersion: v1
kind: ConfigMap
metadata:
  annotations:
    ${LAST_APPLIED}: '{"data":{"mode":"old"}}'
  name: app
  namespace: shop
  resourceVersion: "7"
  uid: u1
data:
  mode: slow # fix this
  flag: "yes"
status:
  phase: Active
`

describe("copying the draft", () => {
  it("removes server-added fields, keeping comments, order and quotes", () => {
    expect(draftYaml(SOURCE)).toBe(`apiVersion: v1
kind: ConfigMap
metadata:
  name: app
  namespace: shop
data:
  mode: slow # fix this
  flag: "yes"
`)
  })

  it("turns a removed field that is an alias source into values when copying a body with aliases", () => {
    const copied = draftYaml(`metadata:
  name: app
  uid: &id u1
data:
  id: *id
`)
    expect(copied).toBe("metadata:\n  name: app\ndata:\n  id: u1\n")
  })

  it("does not drop content even with specially written keys", () => {
    const copied = draftYaml("metadata:\n  uid: u1\ndata:\n  <<: { a: x }\n")
    expect(parseManifest(copied).value).toEqual({
      metadata: {},
      data: { a: "x" },
    })
  })

  it("writes in the diff only the target, that it is not applied yet, and the changed lines", () => {
    const text = draftDiffText(
      parseManifest(SOURCE).value,
      parseManifest(
        SOURCE.replace("slow", "fast")
          .replace('"7"', '"9"')
          .replace("u1", "u2"),
      ).value,
      { resource: "ConfigMap app in shop", cluster: "prod" },
    )
    expect(text.split("\n").slice(0, 4)).toEqual([
      "ConfigMap app in shop on prod",
      "Draft, not applied",
      "--- Read from the cluster",
      "+++ Draft",
    ])
    expect(text.split("\n").filter((line) => /^[-+] /.test(line))).toEqual([
      "-  mode: slow",
      "+  mode: fast",
    ])
    expect(text).not.toContain(LAST_APPLIED)
  })
})
