import { expect, it } from "vitest"
import { startCopy, startRecreation } from "@/domain/create-start"

const WEB = {
  apiVersion: "v1",
  kind: "Service",
  metadata: {
    name: "web",
    namespace: "shop",
    uid: "u1",
    resourceVersion: "7",
    ownerReferences: [{ kind: "App", name: "shop", uid: "gone" }],
    labels: { "app.kubernetes.io/managed-by": "Helm" },
    annotations: {
      "meta.helm.sh/release-name": "shop",
      "meta.helm.sh/release-namespace": "shop",
    },
  },
  spec: { clusterIP: "10.0.0.1", selector: { app: "web" } },
  status: { loadBalancer: {} },
}
const metadataOf = (manifest: unknown) =>
  (manifest as typeof WEB).metadata as Partial<typeof WEB.metadata>

it("recreation strips owner references and server fields, returns their names, and says unsaved edits are left out", () => {
  const start = startRecreation(WEB, true)
  expect(metadataOf(start.manifest)).toMatchObject({
    name: "web",
    namespace: "shop",
  })
  expect(metadataOf(start.manifest).ownerReferences).toBeUndefined()
  expect(start.removed).toEqual(
    expect.arrayContaining([
      "metadata.ownerReferences",
      "metadata.uid",
      "spec.clusterIP",
      "status",
    ]),
  )
  expect(start.notes).toEqual(["Your unsaved edits are not included."])
  expect(startRecreation(WEB, false).notes).toEqual([])
})

it("a copy to the same place changes the name and notes the unchanged selector and the manager", () => {
  const same = startCopy(WEB, {
    namespace: "shop",
    samePlace: true,
    unsaved: false,
  })
  expect(metadataOf(same.manifest).name).toBe("web-copy")
  expect(same.notes.join(" ")).toContain("Helm may manage the original")
  expect(same.notes.join(" ")).toContain("Labels and selectors")

  const other = startCopy(WEB, {
    namespace: "stage",
    samePlace: false,
    unsaved: false,
  })
  expect(metadataOf(other.manifest)).toMatchObject({
    name: "web",
    namespace: "stage",
  })
  expect(other.notes.join(" ")).not.toContain("Labels and selectors")
  // Do not write namespace for kinds without namespaces.
  const { namespace: _, ...metadata } = WEB.metadata
  expect(
    metadataOf(
      startCopy(
        { ...WEB, metadata },
        { namespace: null, samePlace: false, unsaved: false },
      ).manifest,
    ),
  ).not.toHaveProperty("namespace")
})
