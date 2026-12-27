import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useManagedBy } from "@/adapter/in/hooks/useManagedBy"
import {
  APPLICATION_KIND,
  type LinkedText,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"

afterEach(cleanup)

const KUSTOMIZATION_KIND: ResourceKind = {
  group: "kustomize.toolkit.fluxcd.io",
  version: "v1",
  plural: "kustomizations",
  kind: "Kustomization",
  namespaced: true,
  label: "Kustomization",
}
const READ = { unread: false, error: "", failed: [] }

const object = (kind: string, name: string, metadata: object = {}) => ({
  apiVersion: kind === "Pod" ? "v1" : "apps/v1",
  kind,
  metadata: { name, namespace: "shop", uid: `u-${name}`, ...metadata },
})
const ownedBy = (kind: string, name: string, uid = `u-${name}`) => ({
  ownerReferences: [
    { apiVersion: "apps/v1", kind, name, uid, controller: true },
  ],
})
const TRACKED = {
  annotations: {
    "argocd.argoproj.io/tracking-id": "shop:apps/Deployment:shop/web",
  },
}
const FLUX = {
  labels: {
    "kustomize.toolkit.fluxcd.io/name": "apps",
    "kustomize.toolkit.fluxcd.io/namespace": "flux-system",
  },
}
const APPLICATION = {
  metadata: { name: "shop", namespace: "argocd" },
  spec: { destination: { name: "in-cluster" } },
  status: {
    resources: [
      { group: "apps", kind: "Deployment", namespace: "shop", name: "web" },
    ],
  },
}

const refused = (code: number, error: string) => ({
  kind: "refused" as const,
  code,
  error,
  retryable: false,
})

// objects is looked up by "Kind/name". Missing objects are 404.
function setup(objects: Record<string, unknown> = {}) {
  const readObject = vi.fn(
    async (_: string, { kind, name }: ResourceRef): Promise<unknown> => {
      const found = objects[`${kind.kind}/${name}`]
      return found
        ? { kind: "read", readAt: 1, object: found }
        : refused(404, "not found")
    },
  )
  const readObjects = vi.fn(
    async (): Promise<unknown> => ({
      kind: "read",
      readAt: 1,
      table: { columns: [], truncated: false, rows: [{ object: APPLICATION }] },
    }),
  )
  const refusals = new Map<string, string>()
  const context = (target: unknown, rest: object = {}) =>
    ({
      api: { readObject, readObjects },
      connectionId: "c1",
      object: target,
      kinds: [...RESOURCE_KINDS, APPLICATION_KIND],
      kindList: READ,
      live: true,
      yamlLive: false,
      visible: true,
      asked: false,
      reconnects: 0,
      refusals,
      brief: (reason: string) => reason,
      ...rest,
    }) as unknown as DetailContext
  const show = (target: unknown, rest: object = {}) =>
    renderHook((props: DetailContext) => useManagedBy(props), {
      initialProps: context(target, rest),
    })
  return { readObject, readObjects, context, show }
}

const plain = (lines: LinkedText[] | undefined) =>
  lines?.map((line) => line.map(({ text }) => text).join(""))

it("sends not a single request when there is no owner or clue, and none while off screen", async () => {
  const { readObject, readObjects, show } = setup()
  expect(show(object("Deployment", "web")).result.current).toBeNull()
  expect(show(null).result.current).toBeNull()
  const hidden = show(object("Deployment", "web", TRACKED), { live: false })
  await act(async () => {})
  expect(hidden.result.current?.checking).toBe(true)
  expect(readObject).not.toHaveBeenCalled()
  expect(readObjects).not.toHaveBeenCalled()
})

it("reads when a header action asks about a change, even on tabs other than overview and YAML", async () => {
  const { readObjects, show, context } = setup()
  const target = object("Deployment", "web", TRACKED)
  const { rerender } = show(target, { live: false })
  await act(async () => {})
  expect(readObjects).not.toHaveBeenCalled()
  rerender(context(target, { live: false, asked: true }))
  await act(async () => {})
  expect(readObjects).toHaveBeenCalledTimes(1)
})

it("finishes reading the manager even while the rollback screen is open from the Revisions tab", async () => {
  const { readObjects, show, context } = setup()
  const target = object("Deployment", "web", TRACKED)
  const hidden = { live: false, visible: false, active: true }
  const { result, rerender } = show(target, { ...hidden, tab: "events" })
  await act(async () => {})
  expect(readObjects).not.toHaveBeenCalled()
  // Still hidden under a work screen (visible is false).
  rerender(context(target, { ...hidden, tab: "revisions" }))
  await act(async () => {})
  expect(readObjects).toHaveBeenCalledTimes(1)
  expect(result.current?.checking).toBe(false)
})

it("follows owners two levels from a Pod and looks for the top owner's manager in all namespaces, filtered by name", async () => {
  const { readObject, readObjects, show } = setup({
    // A Deployment's annotations are copied to the ReplicaSet, but are not used.
    "ReplicaSet/web-1": object("ReplicaSet", "web-1", {
      ...ownedBy("Deployment", "web"),
      ...TRACKED,
    }),
    "Deployment/web": object("Deployment", "web", TRACKED),
  })
  const { result } = show(
    object("Pod", "web-1-a", ownedBy("ReplicaSet", "web-1")),
  )
  // Shows the immediate owner even while checking.
  expect(result.current).toMatchObject({ checking: true })
  expect(plain(result.current?.lines)).toEqual(["ReplicaSet web-1"])

  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(plain(result.current?.lines)).toEqual([
    "ReplicaSet web-1",
    "Deployment web, which is managed by Argo CD application shop (sync policy: manual)",
  ])
  expect(readObject).toHaveBeenCalledTimes(2)
  expect(readObjects.mock.calls).toEqual([
    [
      "c1",
      APPLICATION_KIND,
      expect.objectContaining({ fieldSelector: "metadata.name=shop" }),
    ],
  ])
  expect(readObjects.mock.calls[0]).not.toHaveProperty([2, "namespace"])
})

it("stops there and writes that it could not be verified when the owner was recreated as a different object", async () => {
  const { readObjects, show } = setup({
    "Deployment/web": object("Deployment", "web", TRACKED),
  })
  const { result } = show(
    object("ReplicaSet", "web-1", ownedBy("Deployment", "web", "u-old")),
  )
  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(plain(result.current?.lines)).toEqual([
    "Deployment web",
    "Could not check what manages Deployment web: a different Deployment with this name now exists",
  ])
  expect(readObjects).not.toHaveBeenCalled()
})

it("stops at 5 levels even if owners form a loop", async () => {
  const { readObject, show } = setup({
    "ReplicaSet/a": object("ReplicaSet", "a", ownedBy("ReplicaSet", "a")),
  })
  const { result } = show(object("Pod", "p", ownedBy("ReplicaSet", "a")))
  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(readObject).toHaveBeenCalledTimes(5)
  expect(plain(result.current?.lines)?.[5]).toBe(
    "Could not check what manages ReplicaSet a: only 5 owners are followed",
  )
})

it("does not resend to the same target after a permission refusal until Refresh or a reconnect", async () => {
  const { readObjects, context, show } = setup()
  readObjects.mockResolvedValue(refused(403, "forbidden"))
  const first = show(object("Deployment", "web", TRACKED))
  await waitFor(() => expect(first.result.current?.checking).toBe(false))
  const lines = [
    "Argo CD application shop (from an annotation, not confirmed)",
    "Could not check Argo CD applications: forbidden",
  ]
  expect(plain(first.result.current?.lines)).toEqual(lines)

  // Opening another resource shows the same reason without sending, and adds that it was not sent.
  first.unmount()
  const api = object("Deployment", "api", {
    annotations: {
      "argocd.argoproj.io/tracking-id": "shop:apps/Deployment:shop/api",
    },
  })
  const second = show(api)
  await waitFor(() => expect(second.result.current?.checking).toBe(false))
  expect(plain(second.result.current?.lines)).toEqual([
    lines[0],
    `${lines[1]}. Not retried automatically. Use Refresh to try again.`,
  ])
  expect(readObjects).toHaveBeenCalledTimes(1)

  await act(async () => second.result.current?.refresh())
  expect(readObjects).toHaveBeenCalledTimes(2)
  second.rerender(context(api, { reconnects: 1 }))
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(3))
})

it("checks a target with a different name even after a permission refusal, and does not reuse another target's reason", async () => {
  const { readObject, readObjects, show } = setup({
    "DaemonSet/b": object("DaemonSet", "b"),
  })
  readObject.mockResolvedValueOnce(refused(403, 'daemonsets "a" is forbidden'))
  const a = show(object("Pod", "a-1", ownedBy("DaemonSet", "a")))
  await waitFor(() => expect(a.result.current?.checking).toBe(false))
  expect(plain(a.result.current?.lines)).toEqual([
    "DaemonSet a",
    'Could not check what manages DaemonSet a: daemonsets "a" is forbidden',
  ])
  const b = show(object("Pod", "b-1", ownedBy("DaemonSet", "b")))
  await waitFor(() => expect(b.result.current?.checking).toBe(false))
  expect(plain(b.result.current?.lines)).toEqual(["DaemonSet b"])

  // The same for a list filtered by name (Application).
  readObjects.mockResolvedValueOnce(refused(403, "forbidden"))
  for (const app of ["shop", "blog"]) {
    const { result } = show(
      object("ConfigMap", app, {
        labels: { "app.kubernetes.io/instance": app },
      }),
    )
    await waitFor(() => expect(result.current?.checking).toBe(false))
  }
  expect(readObjects).toHaveBeenCalledTimes(2)
})

it("does not remember a missing owner (404), and checks other objects of the same kind", async () => {
  const { readObject, show } = setup({
    "Deployment/web": object("Deployment", "web"),
  })
  const gone = show(object("ReplicaSet", "x", ownedBy("Deployment", "gone")))
  await waitFor(() => expect(gone.result.current?.checking).toBe(false))
  expect(plain(gone.result.current?.lines)).toEqual([
    "Deployment gone",
    "Could not check what manages Deployment gone: not found",
  ])
  const other = show(object("ReplicaSet", "y", ownedBy("Deployment", "web")))
  await waitFor(() => expect(other.result.current?.checking).toBe(false))
  expect(plain(other.result.current?.lines)).toEqual(["Deployment web"])
  expect(readObject).toHaveBeenCalledTimes(2)
})

it("counts as checking while waiting for the list of kinds, and checks again once it is read", async () => {
  const kustomization = {
    spec: { interval: "10m" },
    status: {
      inventory: { entries: [{ id: "shop_web_apps_Deployment", v: "v1" }] },
    },
  }
  const { readObject, context, show } = setup({
    "Kustomization/apps": kustomization,
  })
  const web = object("Deployment", "web", FLUX)
  const { result, rerender } = show(web, {
    kindList: { ...READ, unread: true },
  })
  await act(async () => {})
  expect(result.current).toMatchObject({ checking: true, lines: [] })
  expect(readObject).not.toHaveBeenCalled()

  // If the list could not be read, does not take it as not installed, and shows the reason.
  rerender(
    context(web, {
      kindList: { unread: true, error: "timed out", failed: [] },
    }),
  )
  await waitFor(() => expect(result.current?.checking).toBe(false))
  const unconfirmed =
    "Flux Kustomization flux-system/apps (from a label, not confirmed)"
  expect(plain(result.current?.lines)).toEqual([
    unconfirmed,
    "Could not check Flux Kustomization flux-system/apps: timed out",
  ])

  // The same when only that group could not be read.
  rerender(
    context(web, {
      kindList: {
        ...READ,
        failed: [
          {
            groupVersion: "kustomize.toolkit.fluxcd.io/v1",
            reason: "service unavailable",
          },
        ],
      },
    }),
  )
  await waitFor(() =>
    expect(plain(result.current?.lines)?.[1]).toBe(
      "Could not check Flux Kustomization flux-system/apps: service unavailable",
    ),
  )

  // When the kind is found, checks again and settles it.
  rerender(context(web, { kinds: [...RESOURCE_KINDS, KUSTOMIZATION_KIND] }))
  await waitFor(() =>
    expect(plain(result.current?.lines)).toEqual([
      "Flux Kustomization flux-system/apps (every 10m)",
    ]),
  )
  expect(readObject).toHaveBeenCalledTimes(1)
})

it("takes it as not installed and sends no request when the list of kinds was read and the group is absent", async () => {
  const { readObject, readObjects, show } = setup()
  const { result } = show(
    object("Deployment", "web", { ...TRACKED, ...FLUX }),
    { kinds: RESOURCE_KINDS },
  )
  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(plain(result.current?.lines)).toEqual([
    "Argo CD application shop (from an annotation, not confirmed)",
    "Flux Kustomization flux-system/apps (from a label, not confirmed)",
  ])
  expect(readObject).not.toHaveBeenCalled()
  expect(readObjects).not.toHaveBeenCalled()
})

it("shows the name of an owner whose kind is not listed, and writes that it cannot verify beyond it", async () => {
  const { show } = setup()
  const { result } = show(object("Pod", "p", ownedBy("Rollout", "web")))
  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(plain(result.current?.lines)).toEqual([
    "Rollout web",
    "Could not check what manages Rollout web: the cluster does not list the kind Rollout",
  ])
})

it("shows the other results when one target cannot be read, and also reports a failure before sending as a reason", async () => {
  const { readObject, show } = setup()
  readObject.mockRejectedValue("the connection is closed")
  const { result } = show(
    object("Deployment", "web", { ...TRACKED, ...FLUX }),
    {
      kinds: [...RESOURCE_KINDS, APPLICATION_KIND, KUSTOMIZATION_KIND],
    },
  )
  await waitFor(() => expect(result.current?.checking).toBe(false))
  expect(plain(result.current?.lines)).toEqual([
    "Argo CD application shop (sync policy: manual)",
    "Flux Kustomization flux-system/apps (from a label, not confirmed)",
    "Could not check Flux Kustomization flux-system/apps: the connection is closed",
  ])
})

it("does not check again on a re-read behind the overview, and checks again when the marker changes", async () => {
  const { readObjects, context, show } = setup()
  const { result, rerender } = show(object("Deployment", "web", TRACKED))
  await waitFor(() => expect(result.current?.checking).toBe(false))
  rerender(
    context({
      ...object("Deployment", "web", TRACKED),
      status: { replicas: 3 },
    }),
  )
  rerender(
    context(object("Deployment", "web", TRACKED), {
      live: false,
      yamlLive: true,
    }),
  )
  await act(async () => {})
  expect(readObjects).toHaveBeenCalledTimes(1)
  rerender(
    context(
      object("Deployment", "web", {
        annotations: {
          "argocd.argoproj.io/tracking-id":
            "team_shop:apps/Deployment:shop/web",
        },
      }),
    ),
  )
  await waitFor(() => expect(readObjects).toHaveBeenCalledTimes(2))
  expect(readObjects.mock.calls[1]).toHaveProperty([2, "namespace"], "team")
})
