import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { READ_ONLY_REASON } from "@/adapter/in/components/read-only-text"
import {
  canOnlyRead,
  fakeApi,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const NAME = "persistentvolumeclaims-1"
const claim = (requested: string) => ({
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: {
    name: NAME,
    namespace: "kube-system",
    uid: "u1",
    creationTimestamp: "2026-12-01T00:00:00Z",
  },
  spec: {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: requested } },
    storageClassName: "fast",
    volumeName: "pv1",
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" } },
})
const pod = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "web", namespace: "kube-system", uid: "p1" },
  spec: {
    containers: [{ name: "app" }],
    volumes: [{ name: "store", persistentVolumeClaim: { claimName: NAME } }],
  },
  status: { phase: "Running" },
}
const snapshotKind = (kind: string, namespaced: boolean) => ({
  group: "snapshot.storage.k8s.io",
  version: "v1",
  kind,
  plural: `${kind.toLowerCase()}s`,
  namespaced,
  shortNames: [],
})

// A cluster with a PVC bound to a CSI PV and the VolumeSnapshot API.
function storageApi() {
  const fake = fakeApi()
  const { api } = fake
  const { listKinds } = api
  const server = { requested: "10Gi", snapshots: [] as object[] }
  api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        snapshotKind("VolumeSnapshot", true),
        snapshotKind("VolumeSnapshotClass", false),
      ],
    }
  }
  api.getResource = async () => claim(server.requested)
  api.readObject = async (_connectionId, { kind }) => ({
    kind: "read",
    readAt: Date.now(),
    object:
      kind.kind === "PersistentVolume"
        ? {
            spec: {
              persistentVolumeReclaimPolicy: "Delete",
              csi: { driver: "d1" },
            },
          }
        : kind.kind === "StorageClass"
          ? { provisioner: "d1", allowVolumeExpansion: true }
          : claim(server.requested),
  })
  const lists: Record<string, () => object[]> = {
    Pod: () => [pod],
    VolumeSnapshot: () => server.snapshots,
    VolumeSnapshotClass: () => [
      {
        metadata: { name: "csi-class" },
        driver: "d1",
        deletionPolicy: "Retain",
      },
    ],
  }
  api.readObjects = async (_connectionId, { kind }) => ({
    kind: "read",
    readAt: Date.now(),
    table: {
      columns: [],
      truncated: false,
      rows: (lists[kind]?.() ?? []).map((object, at) => ({
        key: String(at),
        name: "",
        namespace: null,
        cells: [],
        object,
      })),
    },
  })
  api.applyManifest = async (_connectionId, manifest) => {
    const made = manifest as { kind: string; metadata: object }
    if (made.kind === "VolumeSnapshot")
      server.snapshots = [
        {
          ...made,
          metadata: {
            ...made.metadata,
            uid: "s1",
            creationTimestamp: "2026-12-20T00:00:00Z",
          },
          status: { readyToUse: true, restoreSize: "10Gi" },
        },
      ]
    return { kind: "done", object: manifest, warnings: [] }
  }
  return { ...fake, server }
}
const describedBy = (element: HTMLElement) =>
  document.getElementById(element.getAttribute("aria-describedby") ?? "")
    ?.textContent
const button = (name: string | RegExp) => screen.getByRole("button", { name })

async function openClaim(api: ClusterApi, writable = true) {
  await openCluster(api, undefined, undefined, { writable })
  fireEvent.click(button("PersistentVolumeClaims"))
  fireEvent.click(await screen.findByRole("cell", { name: NAME }))
  await screen.findByRole("button", { name: "Storage" })
}

it("PVC Storage shows the backing store and Pods using it; confirms Expand and changes only the request", async () => {
  const { api, server, changed } = storageApi()
  await openClaim(api)
  expect(
    await screen.findByText(
      /^Deleting this claim also deletes the PersistentVolume/,
    ),
  ).toBeTruthy()
  // "Pods using it" in Storage and the Used by table.
  expect(
    await screen.findAllByRole("button", { name: "Open Pod/web" }),
  ).toHaveLength(2)

  fireEvent.click(button("Expand"))
  const input = await screen.findByRole("textbox", { name: "New size" })
  fireEvent.change(input, { target: { value: "20Gi" } })
  fireEvent.keyDown(input, { key: "Enter" })
  expect(changed).toEqual([])
  server.requested = "20Gi"
  fireEvent.click(button("Expand to 20Gi"))
  await waitFor(() => expect(changed).toHaveLength(1))
  expect(changed[0]).toMatchObject({
    target: { name: NAME, uid: "u1" },
    change: { expect: [{ value: "10Gi" }] },
  })
  expect(
    (await screen.findAllByText(/^Asked for 20Gi\. No progress/)).length,
  ).toBeGreaterThan(0)
})

it("creating via Take snapshot's New returns to details and lists it, with a link to a PVC restored from it", async () => {
  const { api } = storageApi()
  await openClaim(api)
  await screen.findByText("No VolumeSnapshot of this claim was found.")
  fireEvent.click(button("Take snapshot"))
  const name = await screen.findByRole("textbox", { name: "Snapshot name" })
  fireEvent.change(name, { target: { value: "before" } })
  await screen.findByRole("option", { name: "csi-class (d1)" })
  await waitFor(() =>
    expect(button("Open the manifest").getAttribute("aria-disabled")).not.toBe(
      "true",
    ),
  )
  fireEvent.click(button("Open the manifest"))
  const create = async (text: string) => {
    const notes = await screen.findByRole("region", {
      name: "About this manifest",
    })
    expect(manifestText()).toContain(text)
    fireEvent.click(
      within(notes.closest("[role=dialog]") as HTMLElement).getByRole(
        "button",
        { name: "Create" },
      ),
    )
  }
  await create(`persistentVolumeClaimName: ${NAME}`)
  await screen.findByRole("button", { name: "Open VolumeSnapshot/before" })

  fireEvent.click(button("Restore to new PVC from before"))
  await create("kind: VolumeSnapshot")
  expect(
    await screen.findByRole("button", {
      name: `Open PersistentVolumeClaim/${NAME}-restore`,
    }),
  ).toBeTruthy()
})

it("while Read-only, disables Expand, Take snapshot and restore with a reason", async () => {
  const { api, server } = storageApi()
  server.snapshots = [
    {
      metadata: { name: "s1", creationTimestamp: "2026-12-20T00:00:00Z" },
      spec: { source: { persistentVolumeClaimName: NAME } },
      status: { readyToUse: true },
    },
  ]
  await openClaim(api, false)
  await screen.findByRole("button", { name: "Restore to new PVC from s1" })
  for (const name of ["Expand", "Take snapshot", "Restore to new PVC from s1"])
    expect(describedBy(button(name))).toBe(READ_ONLY_REASON)
})

it("with only read permission, disables Expand and Take snapshot with the permission each needs", async () => {
  const { api } = storageApi()
  canOnlyRead(api)
  await openClaim(api)
  for (const [name, need] of [
    ["Expand", "patch persistentvolumeclaims"],
    ["Take snapshot", "create volumesnapshots.snapshot.storage.k8s.io"],
  ])
    await waitFor(() => {
      expect(button(name).getAttribute("aria-disabled")).toBe("true")
      expect(describedBy(button(name))).toContain(
        `not allowed to ${need} in namespace kube-system`,
      )
    })
})

it("Volumes of a Pod shows the PVC, PV and attached Node, and moves to the PVC", async () => {
  const { api } = storageApi()
  api.getResource = async (_connectionId, { kind }) =>
    kind.kind === "Pod" ? pod : claim("10Gi")
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const table = await screen.findByRole("region", { name: "Volumes" })
  expect(
    await within(table).findByRole("button", {
      name: "Open PersistentVolume/pv1",
    }),
  ).toBeTruthy()
  expect(await within(table).findByText("No attachment found")).toBeTruthy()
  fireEvent.click(
    within(table).getByRole("button", {
      name: `Open PersistentVolumeClaim/${NAME}`,
    }),
  )
  expect(await screen.findByRole("button", { name: "Storage" })).toBeTruthy()
})
