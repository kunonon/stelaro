import { describe, expect, it } from "vitest"
import { LAST_APPLIED, parseManifest } from "@/domain/manifest"
import {
  restoreSave,
  saveDiffText,
  savedVersion,
} from "@/domain/saved-versions"

const deployment = (
  version: string,
  spec: Record<string, unknown>,
  annotations: Record<string, string> = {},
) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "web",
    namespace: "shop",
    uid: "u1",
    resourceVersion: version,
    generation: Number(version),
    managedFields: [{ manager: "stelaro" }],
    annotations: {
      "deployment.kubernetes.io/revision": version,
      ...annotations,
    },
  },
  spec,
  status: { observedGeneration: Number(version) },
})
const WHERE = {
  resource: "Deployment web in shop",
  cluster: "dev",
  savedAt: "2026-12-23 12:03:41 +09:00",
}

describe("undoes a saved change", () => {
  const before = deployment("7", { replicas: 3, paused: false, image: "v1" })
  const after = deployment("8", { replicas: 3, paused: true, image: "v2" })

  it("restores only the fields that save changed, keeping version, status and later changes", () => {
    const current = deployment("9", {
      replicas: 8,
      paused: true,
      image: "v2",
    })
    const result = restoreSave({ before, after }, current)
    if ("error" in result) throw new Error(result.error)
    expect(result.restored).toEqual(["spec.paused", "spec.image"])
    expect(result.skipped).toEqual([])
    const { managedFields: _, ...metadata } = current.metadata
    expect(parseManifest(result.text).value).toEqual({
      ...current,
      metadata,
      spec: { replicas: 8, paused: false, image: "v1" },
    })
  })

  it("does not restore fields changed again after saving, and returns their names", () => {
    const current = deployment("9", { replicas: 3, paused: true, image: "v3" })
    expect(restoreSave({ before, after }, current)).toMatchObject({
      restored: ["spec.paused"],
      skipped: ["spec.image"],
    })
  })

  it("there are no fields to restore if already back to the previous values", () => {
    expect(
      restoreSave({ before, after }, { ...before, status: {} }),
    ).toMatchObject({ restored: [], skipped: [] })
  })
})

describe("diff text", () => {
  it("adds name, cluster and save time, removing status, server fields and last-applied", () => {
    const version = savedVersion(
      0,
      deployment("7", { image: "v1" }, { [LAST_APPLIED]: "old" }),
      deployment("8", { image: "v2" }, { [LAST_APPLIED]: "new" }),
      false,
    )
    expect(saveDiffText(version, WHERE)).toBe(`Deployment web in shop on dev
Saved at 2026-12-23 12:03:41 +09:00
--- Before saving
+++ After saving
@@ -4,4 +4,4 @@
   name: web
   namespace: shop
 spec:
-  image: v1
+  image: v2
`)
  })

  it("for Secrets keeps only the names of changed keys, never recording values", () => {
    const secret = (data?: Record<string, string>) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db", annotations: { [LAST_APPLIED]: "cGxhaW4=" } },
      ...(data ? { data } : {}),
    })
    const version = savedVersion(
      0,
      secret({ password: "b2xk", gone: "eA==" }),
      secret({ password: "bmV3", "app.token": "dG9rZW4=" }),
      true,
    )
    expect(JSON.stringify(version)).not.toMatch(/b2xk|bmV3|eA==|dG9rZW4=/)
    expect(saveDiffText(version, WHERE)).toContain(
      [
        "Secret values are not included. Changed fields:",
        "  data.password: changed",
        "  data.gone: removed",
        "  data[app.token]: added",
      ].join("\n"),
    )
    expect(savedVersion(0, secret(), secret({ a: "eA==" }), true)).toEqual({
      at: 0,
      keys: [{ label: "data.a", change: "added" }],
    })
  })
})
